// Stores evidence-backed suggestions until the user accepts or rejects them.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TaskKind } from "./context-engine.ts";
import type { LongTermMemory, MemoryDraft, MemoryKind } from "./long-term-memory.ts";

export type MemoryEvidenceReference = { traceId: string; label: string; quote: string };
export type MemoryEvidence = {
	kind: "user" | "source" | "answer";
	label: string;
	quote: string;
	supersedesQuote?: string;
	sourceRevision?: string | null;
	supportingRuns?: MemoryEvidenceReference[];
};
export type MemoryProposal = { draft: Pick<MemoryDraft, "kind" | "title" | "content">; evidence: MemoryEvidence };
export type MemoryDecision = "approve" | "reject";
export type MemoryReplacement =
	| { kind: "missing"; quote: string }
	| { kind: "matched"; memoryId: string; version: number; content: string }
	| { kind: "ambiguous"; memories: readonly { memoryId: string; version: number; content: string }[] };
export type MemoryConflict =
	| { kind: "pending_candidate"; id: string; content: string }
	| { kind: "approved_memory"; id: string; content: string }
	| { kind: "replacement_target"; id: string; content: string };

export type MemoryCandidate = Omit<MemoryProposal, "draft"> & {
	draft: MemoryDraft;
	conflicts: MemoryConflict[];
	replacement?: MemoryReplacement;
	id: string;
	traceId: string;
	status: "pending" | "approved" | "rejected";
	memoryId: string | null;
};

type CandidateRow = {
	id: string;
	trace_id: string;
	project_id: string;
	task_kind: TaskKind;
	kind: string;
	title: string;
	content: string;
	evidence: string;
	status: MemoryCandidate["status"];
	memory_id: string | null;
};

export class MemoryCandidateStore {
	readonly #db: DatabaseSync;
	readonly #memory: LongTermMemory;

	constructor(database: DatabaseSync, memory: LongTermMemory) {
		this.#db = database;
		this.#memory = memory;
		this.#createCandidateTable();
		database.exec("CREATE TABLE IF NOT EXISTS memory_candidate_migrations (id INTEGER PRIMARY KEY)");
		this.#migrateCandidateTaskKind();
	}

	#createCandidateTable(): void {
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS memory_candidates (
				id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, project_id TEXT NOT NULL, task_kind TEXT NOT NULL,
				kind TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, evidence TEXT NOT NULL,
				status TEXT NOT NULL DEFAULT 'pending', memory_id TEXT
			);
		`);
	}

	#migrateCandidateTaskKind(): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const migration = this.#db.prepare("SELECT id FROM memory_candidate_migrations WHERE id = 1").get();
			if (migration === undefined) {
				const columns = this.#db.prepare("PRAGMA table_info(memory_candidates)").all() as { name: string }[];
				if (!columns.some(({ name }) => name === "task_kind")) {
					this.#db.exec("ALTER TABLE memory_candidates RENAME TO memory_candidates_legacy");
					this.#createCandidateTable();
					this.#db.exec(`
						INSERT INTO memory_candidates (id, trace_id, project_id, task_kind, kind, title, content, evidence, status, memory_id)
						SELECT id, trace_id, project_id, 'java-research', kind, title, content, evidence, status, memory_id
						FROM memory_candidates_legacy
					`);
					this.#db.exec("DROP TABLE memory_candidates_legacy");
				}
				this.#db.exec(`
					CREATE UNIQUE INDEX IF NOT EXISTS memory_candidate_scope_dedupe
					ON memory_candidates(project_id, task_kind, kind, title, content)
				`);
				this.#db.prepare("INSERT INTO memory_candidate_migrations (id) VALUES (1)").run();
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	propose(traceId: string, projectId: string, taskKind: TaskKind, proposals: readonly MemoryProposal[]): void {
		const insert = this.#db.prepare([
			"INSERT INTO memory_candidates (id, trace_id, project_id, task_kind, kind, title, content, evidence)",
			"SELECT ?, ?, ?, ?, ?, ?, ?, ?",
			"WHERE NOT EXISTS (SELECT 1 FROM memories",
			"WHERE project_id = ? AND task_kind = ? AND kind = ? AND title = ? AND content = ?",
			"AND (expires_at IS NULL OR expires_at > ?))",
			"ON CONFLICT DO NOTHING",
		].join("\n"));
		for (const { draft, evidence } of proposals) {
			if (draft.kind === "procedural" && new Set(evidence.supportingRuns?.map(({ traceId }) => traceId) ?? []).size < 3) continue;
			insert.run(randomUUID(), traceId, projectId, taskKind, draft.kind, draft.title, draft.content, JSON.stringify(evidence),
				projectId, taskKind, draft.kind, draft.title, draft.content, Date.now());
		}
	}

	pending(): MemoryCandidate[] {
		const rows = this.#db.prepare(`
			SELECT * FROM memory_candidates WHERE status = 'pending' ORDER BY rowid DESC LIMIT 100
		`).all() as CandidateRow[];
		return rows.map((row) => this.#candidateOf(row));
	}

	decide(id: string, decision: MemoryDecision, now: number): MemoryCandidate | undefined {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const row = this.#db.prepare("SELECT * FROM memory_candidates WHERE id = ?").get(id) as CandidateRow | undefined;
			const candidate = row === undefined ? undefined : this.#candidateOf(row);
			if (candidate?.status === "pending") {
				if (decision === "approve") {
					candidate.memoryId = this.#approve(candidate, now);
					candidate.status = "approved";
				} else {
					candidate.status = "rejected";
				}
				this.#db.prepare("UPDATE memory_candidates SET status = ?, memory_id = ? WHERE id = ?")
					.run(candidate.status, candidate.memoryId, id);
			}
			this.#db.exec("COMMIT");
			return candidate;
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	#approve(candidate: MemoryCandidate, now: number): string {
		const replacement = candidate.replacement;
		if (replacement === undefined) {
			const reason = candidate.draft.kind === "procedural" ? "用户批准技能候选" : "用户批准记忆候选";
			return this.#memory.add(candidate.draft, now, reason).id;
		}
		if (replacement.kind === "missing") throw new Error("memory_replacement_target_missing");
		if (replacement.kind === "ambiguous") throw new Error("memory_replacement_target_ambiguous");
		const updated = this.#memory.update(replacement.memoryId, replacement.version, candidate.draft, now, "用户批准替代 Profile 版本");
		if (updated === undefined) throw new Error("memory_replacement_target_stale");
		return updated.id;
	}

	#candidateOf(row: CandidateRow): MemoryCandidate {
		const replacement = this.#replacementFor(row);
		return candidateOf(row, this.#conflictsFor(row, replacement), replacement);
	}

	#replacementFor(row: CandidateRow): MemoryReplacement | undefined {
		const evidence = JSON.parse(row.evidence) as MemoryEvidence;
		const supersedesQuote = evidence.supersedesQuote;
		if (supersedesQuote === undefined) return undefined;
		const memories = this.#db.prepare(`
			SELECT id AS memoryId, version, content FROM memories
			WHERE project_id = ? AND kind = 'profile' AND (expires_at IS NULL OR expires_at > ?)
			ORDER BY updated_at DESC
		`).all(row.project_id, Date.now()) as { memoryId: string; version: number; content: string }[];
		const matches = memories.filter(({ content }) => content.includes(supersedesQuote));
		if (matches.length === 0) return { kind: "missing", quote: supersedesQuote };
		if (matches.length === 1) return { kind: "matched", ...matches[0] };
		return { kind: "ambiguous", memories: matches };
	}

	#conflictsFor(row: CandidateRow, replacement: MemoryReplacement | undefined): MemoryConflict[] {
		const pending = this.#db.prepare([
			"SELECT id, content FROM memory_candidates",
			"WHERE project_id = ? AND task_kind = ? AND kind = ? AND title = ? AND content <> ?",
			"AND status = 'pending' AND id <> ? ORDER BY rowid DESC LIMIT 20",
		].join("\n")).all(row.project_id, row.task_kind, row.kind, row.title, row.content, row.id) as { id: string; content: string }[];
		const approved = this.#db.prepare([
			"SELECT id, content FROM memories",
			"WHERE project_id = ? AND task_kind = ? AND kind = ? AND title = ? AND content <> ?",
			"AND (expires_at IS NULL OR expires_at > ?)",
			"ORDER BY rowid DESC LIMIT 20",
		].join("\n")).all(row.project_id, row.task_kind, row.kind, row.title, row.content, Date.now()) as { id: string; content: string }[];
		const conflicts: MemoryConflict[] = [
			...pending.map(({ id, content }) => ({ kind: "pending_candidate" as const, id, content })),
			...approved.map(({ id, content }) => ({ kind: "approved_memory" as const, id, content })),
		];
		if (replacement?.kind === "matched" && !conflicts.some(({ id }) => id === replacement.memoryId)) {
			conflicts.push({ kind: "replacement_target", id: replacement.memoryId, content: replacement.content });
		}
		return conflicts;
	}
}

function candidateOf(
	row: CandidateRow,
	conflicts: MemoryConflict[],
	replacement: MemoryReplacement | undefined,
): MemoryCandidate {
	const evidence = JSON.parse(row.evidence) as MemoryEvidence;
	const kind = memoryKindOf(row.kind);
	const supportingRuns = evidence.supportingRuns ?? [];
	const isSkill = kind === "procedural";
	const source = isSkill ? `经 ${supportingRuns.length} 次独立完成记录验证的技能候选` : `轨迹 ${row.trace_id} · ${evidence.label}`;
	const sourceRef = isSkill && supportingRuns.length > 0
		? supportingRuns.map(({ traceId }) => traceId.slice(0, 64)).join(",")
		: `${row.trace_id}:${evidence.label}`;
	const sourceQuote = isSkill && supportingRuns.length > 0
		? supportingRuns.map(({ traceId, quote }) => `${traceId.slice(0, 64)}: ${quote.slice(0, 240)}`).join("\n")
		: evidence.quote;
	return {
		id: row.id,
		traceId: row.trace_id,
		conflicts,
		...(replacement === undefined ? {} : { replacement }),
		status: row.status,
		memoryId: row.memory_id,
		evidence,
		draft: {
			projectId: row.project_id,
			taskKind: row.task_kind,
			kind,
			title: row.title,
			content: row.content,
			source: source.slice(0, 300),
			sourceType: isSkill ? "trajectory" : evidence.kind,
			sourceRef: sourceRef.slice(0, 512),
			sourceQuote: sourceQuote.slice(0, 1000),
			sourceRevision: evidence.sourceRevision ?? null,
		},
	};
}

function memoryKindOf(kind: string): MemoryKind {
	switch (kind) {
		case "profile":
		case "semantic":
		case "episodic":
		case "procedural":
			return kind;
		case "preference":
			return "profile";
		case "project_fact":
			return "semantic";
		case "task_progress":
		case "delivered_result":
			return "episodic";
		default:
			throw new Error("invalid_memory_candidate_kind");
	}
}
