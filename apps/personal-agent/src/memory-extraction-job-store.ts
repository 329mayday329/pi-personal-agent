// Persists and leases memory extraction jobs so completed runs survive restarts.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TaskKind } from "./context-engine.ts";
import type { MemoryRolloutSummary } from "./memory-rollout-summary.ts";

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 2_000;

export type MemorySource = { label: string; text: string };
export type MemoryExtractionInput = {
	traceId: string;
	projectId: string;
	taskKind: TaskKind;
	message: string;
	reply: string;
	sourceRevision?: string | null;
	sources: readonly MemorySource[];
	rolloutSummary?: MemoryRolloutSummary;
};
export type MemoryExtractionClaim = MemoryExtractionInput & { attempts: number; lease: string };
export type MemoryExtractionJob = {
	traceId: string;
	status: "queued" | "running" | "completed" | "failed";
	attempts: number;
	availableAt: number;
	error: string | null;
};
export type StoredMemoryRolloutSummary = { traceId: string; summary: MemoryRolloutSummary; createdAt: number };

type JobRow = {
	trace_id: string;
	payload: string;
	status: MemoryExtractionJob["status"];
	attempts: number;
	available_at: number;
	error: string | null;
};

/** Persists one extraction payload per completed run. */
export class MemoryExtractionJobStore {
	readonly #db: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#db = database;
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS memory_extraction_jobs (
				trace_id TEXT PRIMARY KEY,
				payload TEXT NOT NULL,
				status TEXT NOT NULL DEFAULT 'queued',
				queued_at INTEGER NOT NULL,
				available_at INTEGER NOT NULL,
				lease TEXT,
				expires_at INTEGER,
				attempts INTEGER NOT NULL DEFAULT 0,
				error TEXT
			);
			CREATE INDEX IF NOT EXISTS memory_extraction_jobs_ready
				ON memory_extraction_jobs(status, available_at, queued_at);
			CREATE TABLE IF NOT EXISTS memory_rollout_summaries (
				trace_id TEXT PRIMARY KEY,
				summary TEXT NOT NULL,
				created_at INTEGER NOT NULL
			);
		`);
	}

	enqueue(input: MemoryExtractionInput, now: number): void {
		const { rolloutSummary, ...payload } = input;
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			this.#db.prepare(`
				INSERT INTO memory_extraction_jobs (trace_id, payload, queued_at, available_at)
				VALUES (?, ?, ?, ?) ON CONFLICT(trace_id) DO NOTHING
			`).run(input.traceId, JSON.stringify(payload), now, now);
			if (rolloutSummary !== undefined) {
				this.#db.prepare(`
					INSERT INTO memory_rollout_summaries (trace_id, summary, created_at)
					VALUES (?, ?, ?) ON CONFLICT(trace_id) DO NOTHING
				`).run(input.traceId, JSON.stringify(rolloutSummary), now);
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	claim(now: number, leaseMs: number): MemoryExtractionClaim | undefined {
		const lease = randomUUID();
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			this.#db.prepare(`
				UPDATE memory_extraction_jobs
				SET status = 'failed', error = 'attempts_exhausted', lease = NULL, expires_at = NULL
				WHERE attempts >= ? AND ((status = 'queued' AND available_at <= ?) OR
					(status = 'running' AND expires_at <= ?))
			`).run(MAX_ATTEMPTS, now, now);
			const row = this.#db.prepare(`
				UPDATE memory_extraction_jobs
				SET status = 'running', attempts = attempts + 1, lease = ?, expires_at = ?, error = NULL
				WHERE trace_id = (
					SELECT trace_id FROM memory_extraction_jobs
					WHERE (status = 'queued' AND available_at <= ?) OR (status = 'running' AND expires_at <= ?)
				ORDER BY queued_at, trace_id LIMIT 1
			) AND attempts < ?
			RETURNING trace_id, payload, attempts
		`).get(lease, now + leaseMs, now, now, MAX_ATTEMPTS) as
				| { trace_id: string; payload: string; attempts: number }
				| undefined;
			this.#db.exec("COMMIT");
			if (row === undefined) return undefined;
			const summary = this.#db.prepare(`
				SELECT summary FROM memory_rollout_summaries WHERE trace_id = ?
			`).get(row.trace_id) as { summary: string } | undefined;
			return {
				...JSON.parse(row.payload) as Omit<MemoryExtractionInput, "rolloutSummary">,
				...(summary === undefined ? {} : { rolloutSummary: JSON.parse(summary.summary) as MemoryRolloutSummary }),
				attempts: row.attempts,
				lease,
			};
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	complete(claim: MemoryExtractionClaim): void {
		this.#db.prepare(`
			UPDATE memory_extraction_jobs
			SET status = 'completed', lease = NULL, expires_at = NULL, error = NULL
			WHERE trace_id = ? AND lease = ?
		`).run(claim.traceId, claim.lease);
	}

	renew(claim: MemoryExtractionClaim, now: number, leaseMs: number): void {
		this.#db.prepare(`
			UPDATE memory_extraction_jobs SET expires_at = ?
			WHERE trace_id = ? AND status = 'running' AND lease = ?
		`).run(now + leaseMs, claim.traceId, claim.lease);
	}

	retry(claim: MemoryExtractionClaim, error: string, now: number): void {
		const exhausted = claim.attempts >= MAX_ATTEMPTS;
		const availableAt = exhausted ? now : now + RETRY_DELAY_MS * 2 ** (claim.attempts - 1);
		this.#db.prepare(`
			UPDATE memory_extraction_jobs
			SET status = ?, available_at = ?, lease = NULL, expires_at = NULL, error = ?
			WHERE trace_id = ? AND lease = ?
		`).run(exhausted ? "failed" : "queued", availableAt, error, claim.traceId, claim.lease);
	}

	nextWakeAt(): number | undefined {
		const row = this.#db.prepare(`
			SELECT min(CASE WHEN status = 'queued' THEN available_at ELSE expires_at END) AS wake_at
			FROM memory_extraction_jobs WHERE status IN ('queued', 'running')
		`).get() as { wake_at: number | null };
		return row.wake_at ?? undefined;
	}

	get(traceId: string): MemoryExtractionJob | undefined {
		const row = this.#db.prepare(`
			SELECT trace_id, status, attempts, available_at, error
			FROM memory_extraction_jobs WHERE trace_id = ?
		`).get(traceId) as JobRow | undefined;
		return row === undefined ? undefined : {
			traceId: row.trace_id, status: row.status, attempts: row.attempts,
			availableAt: row.available_at, error: row.error,
		};
	}

	recentRolloutSummaries(limit: number): StoredMemoryRolloutSummary[] {
		const rows = this.#db.prepare(`
			SELECT trace_id, summary, created_at FROM memory_rollout_summaries
			ORDER BY created_at DESC, trace_id LIMIT ?
		`).all(limit) as { trace_id: string; summary: string; created_at: number }[];
		return rows.map(({ trace_id, summary, created_at }) => ({
			traceId: trace_id, summary: JSON.parse(summary) as MemoryRolloutSummary, createdAt: created_at,
		}));
	}
}
