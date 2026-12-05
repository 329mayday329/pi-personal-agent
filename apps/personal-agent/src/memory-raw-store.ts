// Stores evidence-checked memory proposals before consolidation or owner review.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TaskKind } from "./context-engine.ts";
import type { MemoryProposal } from "./memory-candidate-store.ts";

export type RawMemoryEntry = MemoryProposal & {
	id: string;
	traceId: string;
	projectId: string;
	taskKind: TaskKind;
	createdAt: number;
};

type RawMemoryRow = {
	id: string;
	trace_id: string;
	project_id: string;
	task_kind: TaskKind;
	kind: MemoryProposal["draft"]["kind"];
	title: string;
	content: string;
	evidence: string;
	created_at: number;
};

/** Persists validated extraction proposals without merging separate task runs. */
export class MemoryRawStore {
	readonly #db: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#db = database;
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS memory_raw_entries (
				id TEXT PRIMARY KEY,
				trace_id TEXT NOT NULL,
				project_id TEXT NOT NULL,
				task_kind TEXT NOT NULL,
				kind TEXT NOT NULL,
				title TEXT NOT NULL,
				content TEXT NOT NULL,
				evidence TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				UNIQUE(trace_id, project_id, task_kind, kind, title, content, evidence)
			);
			CREATE INDEX IF NOT EXISTS memory_raw_entries_recent
				ON memory_raw_entries(created_at DESC, trace_id);
		`);
	}

	record(traceId: string, projectId: string, taskKind: TaskKind, proposals: readonly MemoryProposal[], now: number): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const insert = this.#db.prepare(`
				INSERT INTO memory_raw_entries (id, trace_id, project_id, task_kind, kind, title, content, evidence, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
			`);
			for (const { draft, evidence } of proposals) {
				insert.run(randomUUID(), traceId, projectId, taskKind, draft.kind, draft.title, draft.content,
					JSON.stringify(evidence), now);
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	recent(limit: number): RawMemoryEntry[] {
		const rows = this.#db.prepare(`
			SELECT id, trace_id, project_id, task_kind, kind, title, content, evidence, created_at
			FROM memory_raw_entries ORDER BY created_at DESC, rowid DESC LIMIT ?
		`).all(limit) as RawMemoryRow[];
		return rows.map((row) => ({
			id: row.id,
			traceId: row.trace_id,
			projectId: row.project_id,
			taskKind: row.task_kind,
			draft: { kind: row.kind, title: row.title, content: row.content },
			evidence: JSON.parse(row.evidence) as MemoryProposal["evidence"],
			createdAt: row.created_at,
		}));
	}
}
