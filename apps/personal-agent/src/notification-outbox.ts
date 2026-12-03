// Persists opted-in results until the local client acknowledges them.

import type { DatabaseSync } from "node:sqlite";

export type Notification = { eventId: string; message: string; createdAt: number };

export class NotificationOutbox {
	readonly #db: DatabaseSync;

	constructor(inboxDatabase: DatabaseSync) {
		this.#db = inboxDatabase;
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS notifications (
				event_id TEXT PRIMARY KEY, message TEXT NOT NULL, created_at INTEGER NOT NULL, acknowledged_at INTEGER
			);
		`);
	}

	enqueue(eventId: string, message: string, now: number): void {
		this.#db.prepare(`
			INSERT INTO notifications (event_id, message, created_at) VALUES (?, ?, ?) ON CONFLICT(event_id) DO NOTHING
		`).run(eventId, message, now);
	}

	pending(limit: number): Notification[] {
		return this.#db.prepare(`
			SELECT event_id AS eventId, message, created_at AS createdAt FROM notifications
			WHERE acknowledged_at IS NULL ORDER BY created_at, rowid LIMIT ?
		`).all(limit) as Notification[];
	}

	acknowledge(eventId: string, now: number): boolean {
		const result = this.#db.prepare(`
			UPDATE notifications SET acknowledged_at = coalesce(acknowledged_at, ?) WHERE event_id = ?
		`).run(now, eventId);
		return result.changes !== 0;
	}
}
