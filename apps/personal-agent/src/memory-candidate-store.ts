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
	sourceRevision?: string | null;
	supportingRuns?: MemoryEvidenceReference[];
};
export type MemoryProposal = { draft: Pick<MemoryDraft, "kind" | "title" | "content">; evidence: MemoryEvidence };
export type MemoryDecision = "approve" | "reject";
export type MemoryConflict =
	| { kind: "pending_candidate"; id: string; content: string }
	| { kind: "approved_memory"; id: string; content: string };

export type MemoryCandidate = Omit<MemoryProposal, "draft"> & {
	draft: MemoryDraft;
	conflicts: MemoryConflict[];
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
		return rows.map((row) => candidateOf(row, this.#conflictsFor(row)));
	}

	decide(id: string, decision: MemoryDecision, now: number): MemoryCandidate | undefined {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const row = this.#db.prepare("SELECT * FROM memory_candidates WHERE id = ?").get(id) as CandidateRow | undefined;
			const candidate = row === undefined ? undefined : candidateOf(row, this.#conflictsFor(row));
			if (candidate?.status === "pending") {
				if (decision === "approve") {
					const reason = candidate.draft.kind === "procedural" ? "用户批准技能候选" : "用户批准记忆候选";
					candidate.memoryId = this.#memory.add(candidate.draft, now, reason).id;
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

	#conflictsFor(row: CandidateRow): MemoryConflict[] {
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
		return [
			...pending.map(({ id, content }) => ({ kind: "pending_candidate" as const, id, content })),
			...approved.map(({ id, content }) => ({ kind: "approved_memory" as const, id, content })),
		];
	}
}

function candidateOf(row: CandidateRow, conflicts: MemoryConflict[]): MemoryCandidate {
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
