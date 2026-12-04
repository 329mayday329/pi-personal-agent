// The durable single-owner event queue, with expiring claims and stable source IDs.

import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { AdaptiveCheckpoints } from "./adaptive-checkpoints.ts";
import { ApprovalStore } from "./approval-store.ts";
import { CodingRunStore, type CodingRunStatus } from "./coding-run-store.ts";
import { NotificationOutbox } from "./notification-outbox.ts";
import type { TurnInput } from "./workflow-manager.ts";

export type PersonalEvent = {
	id: string;
	status: "queued" | "running" | "awaiting_approval" | "completed" | "failed";
	attempts: number;
	reply: string | null;
	error: string | null;
	codingRun?: { runId: string; workspaceId: string; status: CodingRunStatus };
};
export type EventClaim = { id: string; sessionId: string; turn: TurnInput; lease: string; attempts: number };

export class EventInbox {
	readonly #db: DatabaseSync;
	readonly notifications: NotificationOutbox;
	readonly approvals: ApprovalStore;
	readonly checkpoints: AdaptiveCheckpoints;
	readonly codingRuns: CodingRunStore;

	constructor(databasePath: string) {
		this.#db = new DatabaseSync(databasePath);
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS events (
				id TEXT PRIMARY KEY, source_id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL,
				turn TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', queued_at INTEGER NOT NULL,
				available_at INTEGER NOT NULL, lease TEXT, expires_at INTEGER,
				attempts INTEGER NOT NULL DEFAULT 0, reply TEXT, error TEXT
			);
			CREATE INDEX IF NOT EXISTS events_ready ON events(status, available_at);
		`);
		this.notifications = new NotificationOutbox(this.#db);
		this.approvals = new ApprovalStore(this.#db, this.notifications);
		this.checkpoints = new AdaptiveCheckpoints(this.#db);
		this.codingRuns = new CodingRunStore(this.#db);
	}

	enqueue(sourceId: string, sessionId: string, turn: TurnInput, now: number): PersonalEvent {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			this.#db.prepare(`
				INSERT INTO events (id, source_id, session_id, turn, queued_at, available_at)
				VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(source_id) DO NOTHING
			`).run(randomUUID(), sourceId, sessionId, JSON.stringify(turn), now, now);
			const event = this.#db.prepare("SELECT id, turn FROM events WHERE source_id = ?")
				.get(sourceId) as { id: string; turn: string };
			const storedTurn = JSON.parse(event.turn) as TurnInput;
			if (storedTurn.taskKind === "repo-coding" && storedTurn.projectId !== undefined &&
				this.codingRuns.byEvent(event.id) === undefined) {
				const workspaceId = randomUUID();
				const resumedTurn = { ...storedTurn, workspaceId };
				this.#db.prepare("UPDATE events SET turn = ? WHERE id = ?").run(JSON.stringify(resumedTurn), event.id);
				this.codingRuns.allocate(event.id, storedTurn.projectId, workspaceId, now);
			}
			const result = this.#db.prepare("SELECT id, status, attempts, reply, error FROM events WHERE id = ?")
				.get(event.id) as PersonalEvent | undefined;
			const codingRun = this.codingRuns.byEvent(event.id);
			this.#db.exec("COMMIT");
			// The row was inserted or selected inside this transaction.
			return codingRun === undefined ? result! : {
				...result!,
				codingRun: { runId: codingRun.runId, workspaceId: codingRun.workspaceId, status: codingRun.status },
			};
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	get(id: string): PersonalEvent | undefined {
		const event = this.#db.prepare("SELECT id, status, attempts, reply, error FROM events WHERE id = ?")
			.get(id) as PersonalEvent | undefined;
		const codingRun = this.codingRuns.byEvent(id);
		return event === undefined || codingRun === undefined ? event : {
			...event,
			codingRun: { runId: codingRun.runId, workspaceId: codingRun.workspaceId, status: codingRun.status },
		};
	}

	claim(now: number, leaseMs: number): EventClaim | undefined {
		const lease = randomUUID();
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const row = this.#db.prepare(`
				UPDATE events SET status = 'running', attempts = attempts + 1, lease = ?, expires_at = ?, error = NULL
				WHERE id = (
					SELECT id FROM events WHERE (status = 'queued' AND available_at <= ?)
						OR (status = 'running' AND expires_at <= ?)
					ORDER BY queued_at, rowid LIMIT 1
				) AND NOT EXISTS (SELECT 1 FROM events WHERE status = 'running' AND expires_at > ?)
				RETURNING id, session_id, turn, attempts
			`).get(lease, now + leaseMs, now, now, now) as
				| { id: string; session_id: string; turn: string; attempts: number }
				| undefined;
			if (row === undefined) {
				this.#db.exec("COMMIT");
				return undefined;
			}
			// Queue payloads are written only through the validated gateway enqueue path.
			const turn = JSON.parse(row.turn) as TurnInput;
			if (turn.taskKind === "repo-coding") this.codingRuns.setStatus(row.id, "running", now);
			this.#db.exec("COMMIT");
			return { id: row.id, sessionId: row.session_id, turn, lease, attempts: row.attempts };
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	complete(claim: EventClaim, reply: string): void {
		// Keep the result and notification in the same commit, including when the worker is interrupted.
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const result = this.#db.prepare(`
				UPDATE events SET status = 'completed', reply = ?, lease = NULL, expires_at = NULL
				WHERE id = ? AND lease = ?
			`).run(reply, claim.id, claim.lease);
			if (result.changes !== 0) {
				this.checkpoints.remove(claim.id);
				if (claim.turn.taskKind === "repo-coding") this.codingRuns.setStatus(claim.id, "completed", Date.now());
				if (claim.turn.notify && reply.trim() !== "") this.notifications.enqueue(claim.id, reply, Date.now());
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	renew(claim: EventClaim, now: number, leaseMs: number): boolean {
		const result = this.#db.prepare(`
			UPDATE events SET expires_at = ? WHERE id = ? AND lease = ? AND expires_at > ?
		`).run(now + leaseMs, claim.id, claim.lease, now);
		return result.changes === 1;
	}

	fail(claim: EventClaim, error: string): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const result = this.#db.prepare(`
				UPDATE events SET status = 'failed', error = ?, lease = NULL, expires_at = NULL
				WHERE id = ? AND lease = ?
			`).run(error, claim.id, claim.lease);
			if (result.changes !== 0) {
				this.checkpoints.remove(claim.id);
				if (claim.turn.taskKind === "repo-coding") this.codingRuns.setStatus(claim.id, "failed", Date.now());
			}
			this.#db.exec("COMMIT");
		} catch (failure) {
			this.#db.exec("ROLLBACK");
			throw failure;
		}
	}

	retry(claim: EventClaim, error: string, at: number): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const result = this.#db.prepare(`
				UPDATE events SET status = 'queued', error = ?, available_at = ?, lease = NULL, expires_at = NULL
				WHERE id = ? AND lease = ?
			`).run(error, at, claim.id, claim.lease);
			if (result.changes !== 0 && claim.turn.taskKind === "repo-coding") this.codingRuns.setStatus(claim.id, "queued", at);
			this.#db.exec("COMMIT");
		} catch (failure) {
			this.#db.exec("ROLLBACK");
			throw failure;
		}
	}

	close(): void {
		this.#db.close();
	}
}
