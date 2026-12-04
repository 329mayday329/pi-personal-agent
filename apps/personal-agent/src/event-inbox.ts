// The durable single-owner event queue, with expiring claims and stable source IDs.

import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { AdaptiveCheckpoints } from "./adaptive-checkpoints.ts";
import { ApprovalStore } from "./approval-store.ts";
import { NotificationOutbox } from "./notification-outbox.ts";
import type { TurnInput } from "./workflow-manager.ts";

export type PersonalEvent = {
	id: string;
	status: "queued" | "running" | "awaiting_approval" | "completed" | "failed";
	attempts: number;
	reply: string | null;
	error: string | null;
};
export type EventClaim = { id: string; sessionId: string; turn: TurnInput; lease: string; attempts: number };

export class EventInbox {
	readonly #db: DatabaseSync;
	readonly notifications: NotificationOutbox;
	readonly approvals: ApprovalStore;
	readonly checkpoints: AdaptiveCheckpoints;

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
	}

	enqueue(sourceId: string, sessionId: string, turn: TurnInput, now: number): PersonalEvent {
		this.#db.prepare(`
			INSERT INTO events (id, source_id, session_id, turn, queued_at, available_at)
			VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(source_id) DO NOTHING
		`).run(randomUUID(), sourceId, sessionId, JSON.stringify(turn), now, now);
		// The insert or its unique-key conflict leaves exactly one row for the source ID.
		return this.#db.prepare("SELECT id, status, attempts, reply, error FROM events WHERE source_id = ?")
			.get(sourceId) as PersonalEvent;
	}

	get(id: string): PersonalEvent | undefined {
		return this.#db.prepare("SELECT id, status, attempts, reply, error FROM events WHERE id = ?")
			.get(id) as PersonalEvent | undefined;
	}

	claim(now: number, leaseMs: number): EventClaim | undefined {
		const lease = randomUUID();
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
		if (row === undefined) return undefined;
		// Queue payloads are written only through the validated gateway enqueue path.
		return { id: row.id, sessionId: row.session_id, turn: JSON.parse(row.turn) as TurnInput, lease, attempts: row.attempts };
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
		const result = this.#db.prepare(`
			UPDATE events SET status = 'failed', error = ?, lease = NULL, expires_at = NULL
			WHERE id = ? AND lease = ?
		`).run(error, claim.id, claim.lease);
		if (result.changes !== 0) this.checkpoints.remove(claim.id);
	}

	retry(claim: EventClaim, error: string, at: number): void {
		this.#db.prepare(`
			UPDATE events SET status = 'queued', error = ?, available_at = ?, lease = NULL, expires_at = NULL
			WHERE id = ? AND lease = ?
		`).run(error, at, claim.id, claim.lease);
	}

	close(): void {
		this.#db.close();
	}
}
