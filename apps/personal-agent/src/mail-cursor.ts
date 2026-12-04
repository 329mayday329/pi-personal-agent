// Stores the last processed QQ mailbox UID for restart recovery.

import { DatabaseSync } from "node:sqlite";

export type MailCursor = { uidValidity: string; lastUid: number };

export class MailCursorStore {
	readonly #db: DatabaseSync;

	constructor(databasePath: string) {
		this.#db = new DatabaseSync(databasePath);
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS mail_cursor (
				id INTEGER PRIMARY KEY CHECK (id = 1), uid_validity TEXT NOT NULL, last_uid INTEGER NOT NULL
			);
		`);
	}

	get(): MailCursor | undefined {
		return this.#db.prepare(`
			SELECT uid_validity AS uidValidity, last_uid AS lastUid FROM mail_cursor WHERE id = 1
		`).get() as MailCursor | undefined;
	}

	initialize(uidValidity: string, lastUid: number): void {
		this.#db.prepare(`
			INSERT INTO mail_cursor (id, uid_validity, last_uid) VALUES (1, ?, ?)
			ON CONFLICT(id) DO UPDATE SET uid_validity = excluded.uid_validity, last_uid = excluded.last_uid
		`).run(uidValidity, lastUid);
	}

	advance(uidValidity: string, uid: number): void {
		this.#db.prepare(`
			UPDATE mail_cursor SET last_uid = ? WHERE id = 1 AND uid_validity = ? AND last_uid < ?
		`).run(uid, uidValidity, uid);
	}

	close(): void {
		this.#db.close();
	}
}
