// Stores evidence-checked memory proposals before consolidation or owner review.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TaskKind } from "./context-engine.ts";
import type { MemoryEvidence, MemoryEvidenceReference, MemoryProposal } from "./memory-candidate-store.ts";

export type RawMemoryEntry = MemoryProposal & {
	id: string;
	traceId: string;
	projectId: string;
	taskKind: TaskKind;
	createdAt: number;
	status: "pending" | "running" | "consolidated" | "failed";
	attempts: number;
	error: string | null;
};
export type RawMemoryClaim = RawMemoryEntry & { lease: string };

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
	status: RawMemoryEntry["status"];
	attempts: number;
	error: string | null;
};

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 2_000;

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
			CREATE TABLE IF NOT EXISTS memory_raw_consolidations (
				raw_entry_id TEXT PRIMARY KEY,
				status TEXT NOT NULL DEFAULT 'pending',
				available_at INTEGER NOT NULL,
				lease TEXT,
				expires_at INTEGER,
				attempts INTEGER NOT NULL DEFAULT 0,
				error TEXT
			);
			CREATE INDEX IF NOT EXISTS memory_raw_consolidations_ready
				ON memory_raw_consolidations(status, available_at);
			INSERT INTO memory_raw_consolidations (raw_entry_id, status, available_at)
			SELECT id, 'pending', created_at FROM memory_raw_entries
			WHERE id NOT IN (SELECT raw_entry_id FROM memory_raw_consolidations);
		`);
	}

	record(traceId: string, projectId: string, taskKind: TaskKind, proposals: readonly MemoryProposal[], now: number): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const insert = this.#db.prepare(`
				INSERT INTO memory_raw_entries (id, trace_id, project_id, task_kind, kind, title, content, evidence, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id
			`);
			for (const { draft, evidence } of proposals) {
				const id = randomUUID();
				const inserted = insert.get(id, traceId, projectId, taskKind, draft.kind, draft.title, draft.content,
					JSON.stringify(evidence), now);
				if (inserted !== undefined) {
					this.#db.prepare(`
						INSERT INTO memory_raw_consolidations (raw_entry_id, status, available_at) VALUES (?, 'pending', ?)
					`).run(id, now);
				}
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	recent(limit: number): RawMemoryEntry[] {
		const rows = this.#db.prepare(`
			SELECT entries.id, entries.trace_id, entries.project_id, entries.task_kind, entries.kind,
				entries.title, entries.content, entries.evidence, entries.created_at,
				consolidations.status, consolidations.attempts, consolidations.error
			FROM memory_raw_entries AS entries
			JOIN memory_raw_consolidations AS consolidations ON consolidations.raw_entry_id = entries.id
			ORDER BY entries.created_at DESC, entries.rowid DESC LIMIT ?
		`).all(limit) as RawMemoryRow[];
		return rows.map(rawEntryOf);
	}

	/** Returns recent independent answer-backed runs supporting the same procedural method. */
	supportingRuns(claim: RawMemoryClaim): MemoryEvidenceReference[] {
		const rows = this.#db.prepare(`
			SELECT trace_id AS traceId, evidence FROM memory_raw_entries
			WHERE project_id = ? AND task_kind = ? AND kind = 'procedural' AND title = ? AND content = ?
			ORDER BY created_at DESC, rowid DESC LIMIT 100
		`).all(claim.projectId, claim.taskKind, claim.draft.title, claim.draft.content) as
			{ traceId: string; evidence: string }[];
		const traces = new Set<string>();
		const references: MemoryEvidenceReference[] = [];
		for (const row of rows) {
			if (traces.has(row.traceId)) continue;
			traces.add(row.traceId);
			const evidence = JSON.parse(row.evidence) as MemoryEvidence;
			references.push({ traceId: row.traceId, label: evidence.label, quote: evidence.quote });
			if (references.length === 3) break;
		}
		return references;
	}

	claim(now: number, leaseMs: number): RawMemoryClaim | undefined {
		const lease = randomUUID();
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			this.#db.prepare(`
				UPDATE memory_raw_consolidations
				SET status = 'failed', error = 'attempts_exhausted', lease = NULL, expires_at = NULL
				WHERE attempts >= ? AND ((status = 'pending' AND available_at <= ?) OR
					(status = 'running' AND expires_at <= ?))
			`).run(MAX_ATTEMPTS, now, now);
			const row = this.#db.prepare(`
				UPDATE memory_raw_consolidations
				SET status = 'running', attempts = attempts + 1, lease = ?, expires_at = ?, error = NULL
				WHERE raw_entry_id = (
					SELECT raw_entry_id FROM memory_raw_consolidations
					WHERE (status = 'pending' AND available_at <= ?) OR (status = 'running' AND expires_at <= ?)
					ORDER BY available_at, raw_entry_id LIMIT 1
				) AND attempts < ?
				RETURNING raw_entry_id, attempts
			`).get(lease, now + leaseMs, now, now, MAX_ATTEMPTS) as { raw_entry_id: string; attempts: number } | undefined;
			this.#db.exec("COMMIT");
			if (row === undefined) return undefined;
			const entry = this.#db.prepare(`
				SELECT entries.id, entries.trace_id, entries.project_id, entries.task_kind, entries.kind,
					entries.title, entries.content, entries.evidence, entries.created_at,
					consolidations.status, consolidations.attempts, consolidations.error
				FROM memory_raw_entries AS entries
				JOIN memory_raw_consolidations AS consolidations ON consolidations.raw_entry_id = entries.id
				WHERE entries.id = ?
			`).get(row.raw_entry_id) as RawMemoryRow;
			return { ...rawEntryOf(entry), attempts: row.attempts, lease };
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	complete(claim: RawMemoryClaim): void {
		this.#db.prepare(`
			UPDATE memory_raw_consolidations
			SET status = 'consolidated', lease = NULL, expires_at = NULL, error = NULL
			WHERE raw_entry_id = ? AND status = 'running' AND lease = ?
		`).run(claim.id, claim.lease);
	}

	retry(claim: RawMemoryClaim, error: string, now: number): void {
		const exhausted = claim.attempts >= MAX_ATTEMPTS;
		const availableAt = exhausted ? now : now + RETRY_DELAY_MS * 2 ** (claim.attempts - 1);
		this.#db.prepare(`
			UPDATE memory_raw_consolidations
			SET status = ?, available_at = ?, lease = NULL, expires_at = NULL, error = ?
			WHERE raw_entry_id = ? AND status = 'running' AND lease = ?
		`).run(exhausted ? "failed" : "pending", availableAt, error, claim.id, claim.lease);
	}
}

function rawEntryOf(row: RawMemoryRow): RawMemoryEntry {
	return {
		id: row.id,
		traceId: row.trace_id,
		projectId: row.project_id,
		taskKind: row.task_kind,
		draft: { kind: row.kind, title: row.title, content: row.content },
		evidence: JSON.parse(row.evidence) as MemoryProposal["evidence"],
		createdAt: row.created_at,
		status: row.status,
		attempts: row.attempts,
		error: row.error,
	};
}
