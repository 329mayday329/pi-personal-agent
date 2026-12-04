// Stores evidence-backed suggestions until the user accepts or rejects them.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { LongTermMemory, MemoryDraft, MemoryKind } from "./long-term-memory.ts";

export type MemoryEvidence = { kind: "user" | "source" | "answer"; label: string; quote: string; sourceRevision?: string | null };
export type MemoryProposal = { draft: Pick<MemoryDraft, "kind" | "title" | "content">; evidence: MemoryEvidence };
export type MemoryDecision = "approve" | "reject";

export type MemoryCandidate = Omit<MemoryProposal, "draft"> & {
	draft: MemoryDraft;
	id: string;
	traceId: string;
	status: "pending" | "approved" | "rejected";
	memoryId: string | null;
};

type CandidateRow = {
	id: string;
	trace_id: string;
	project_id: string;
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
		database.exec(`
			CREATE TABLE IF NOT EXISTS memory_candidates (
				id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, project_id TEXT NOT NULL,
				kind TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, evidence TEXT NOT NULL,
				status TEXT NOT NULL DEFAULT 'pending', memory_id TEXT,
				UNIQUE(project_id, kind, title, content)
			);
		`);
	}

	propose(traceId: string, projectId: string, proposals: readonly MemoryProposal[]): void {
		const insert = this.#db.prepare(`
			INSERT INTO memory_candidates (id, trace_id, project_id, kind, title, content, evidence)
			VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, kind, title, content) DO NOTHING
		`);
		for (const { draft, evidence } of proposals) {
			insert.run(randomUUID(), traceId, projectId, draft.kind, draft.title, draft.content, JSON.stringify(evidence));
		}
	}

	pending(): MemoryCandidate[] {
		const rows = this.#db.prepare(`
			SELECT * FROM memory_candidates WHERE status = 'pending' ORDER BY rowid DESC LIMIT 100
		`).all() as CandidateRow[];
		return rows.map(candidateOf);
	}

	decide(id: string, decision: MemoryDecision, now: number): MemoryCandidate | undefined {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const row = this.#db.prepare("SELECT * FROM memory_candidates WHERE id = ?").get(id) as CandidateRow | undefined;
			const candidate = row === undefined ? undefined : candidateOf(row);
			if (candidate?.status === "pending") {
				if (decision === "approve") {
					candidate.memoryId = this.#memory.add(candidate.draft, now, "用户批准记忆候选").id;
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
}

function candidateOf(row: CandidateRow): MemoryCandidate {
	const evidence = JSON.parse(row.evidence) as MemoryEvidence;
	const kind = memoryKindOf(row.kind);
	return {
		id: row.id,
		traceId: row.trace_id,
		status: row.status,
		memoryId: row.memory_id,
		evidence,
		draft: {
			projectId: row.project_id,
			taskKind: "java-research",
			kind,
			title: row.title,
			content: row.content,
			source: `轨迹 ${row.trace_id} · ${evidence.label}`.slice(0, 300),
			sourceType: evidence.kind,
			sourceRef: `${row.trace_id}:${evidence.label}`.slice(0, 512),
			sourceQuote: evidence.quote,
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
