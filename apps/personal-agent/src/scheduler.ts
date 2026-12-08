// Stores follow-ups and periodic schedules, promoting due occurrences to the inbox.

import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { EventInbox, PersonalEvent } from "./event-inbox.ts";
import { nextNineInShanghai, shanghaiDate, todayNineInShanghai } from "./daily-intelligence-date.ts";
import type { TurnInput } from "./workflow-manager.ts";

const DAILY_INTELLIGENCE_SCHEDULE_ID = "daily-ai-agent-intelligence";
const DAILY_INTELLIGENCE_SESSION_ID = "daily-intelligence";

export type Schedule = {
	id: string;
	status: "scheduled" | "fired" | "cancelled";
	dueAt: number;
	repeatMs: number | null;
	lastEventId: string | null;
};

export class Scheduler {
	readonly #db: DatabaseSync;
	readonly #inbox: EventInbox;

	constructor(databasePath: string, inbox: EventInbox) {
		this.#inbox = inbox;
		this.#db = new DatabaseSync(databasePath);
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS schedules (
				id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn TEXT NOT NULL,
				status TEXT NOT NULL DEFAULT 'scheduled', due_at INTEGER NOT NULL, repeat_ms INTEGER, last_event_id TEXT
			);
			CREATE INDEX IF NOT EXISTS schedules_due ON schedules(status, due_at);
		`);
	}

	schedule(sessionId: string, turn: TurnInput, dueAt: number, repeatMs: number | null): Schedule {
		const id = randomUUID();
		this.#db.prepare("INSERT INTO schedules (id, session_id, turn, due_at, repeat_ms) VALUES (?, ?, ?, ?, ?)")
			.run(id, sessionId, JSON.stringify(turn), dueAt, repeatMs);
		return { id, status: "scheduled", dueAt, repeatMs, lastEventId: null };
	}

	ensureDailyIntelligence(now: number): Schedule {
		const existing = this.get(DAILY_INTELLIGENCE_SCHEDULE_ID);
		if (existing !== undefined) return existing;
		const dueAt = todayNineInShanghai(now);
		const turn: TurnInput = {
			message: "",
			taskKind: "daily-intelligence",
			sourcePaths: [],
			notify: true,
		};
		this.#db.prepare(`
			INSERT INTO schedules (id, session_id, turn, due_at, repeat_ms)
			VALUES (?, ?, ?, ?, ?)
		`).run(DAILY_INTELLIGENCE_SCHEDULE_ID, DAILY_INTELLIGENCE_SESSION_ID, JSON.stringify(turn), dueAt, 24 * 60 * 60 * 1000);
		return { id: DAILY_INTELLIGENCE_SCHEDULE_ID, status: "scheduled", dueAt, repeatMs: 24 * 60 * 60 * 1000, lastEventId: null };
	}

	triggerDailyIntelligence(now: number): PersonalEvent {
		const date = shanghaiDate(now);
		return this.#inbox.enqueue(
			`daily-intelligence:${date}`,
			DAILY_INTELLIGENCE_SESSION_ID,
			{ message: date, taskKind: "daily-intelligence", sourcePaths: [], notify: true },
			now,
		);
	}

	dailyIntelligenceSchedule(): Schedule | undefined {
		return this.get(DAILY_INTELLIGENCE_SCHEDULE_ID);
	}

	get(id: string): Schedule | undefined {
		return this.#db.prepare(`
			SELECT id, status, due_at AS dueAt, repeat_ms AS repeatMs, last_event_id AS lastEventId FROM schedules WHERE id = ?
		`)
			.get(id) as Schedule | undefined;
	}

	cancel(id: string): Schedule | undefined {
		this.#db.prepare("UPDATE schedules SET status = 'cancelled' WHERE id = ? AND status = 'scheduled'").run(id);
		return this.get(id);
	}

	tick(now: number): number {
		const due = this.#db.prepare(`
			SELECT session_id, turn, id, due_at, repeat_ms FROM schedules
			WHERE status = 'scheduled' AND due_at <= ? ORDER BY due_at, rowid LIMIT 50
		`).all(now) as { session_id: string; turn: string; id: string; due_at: number; repeat_ms: number | null }[];
		for (const { id, session_id, turn, due_at, repeat_ms } of due) {
			// A crash after the inbox commit replays the same occurrence ID before advancing the schedule.
			const savedTurn = JSON.parse(turn) as TurnInput;
			const dailyIntelligence = savedTurn.taskKind === "daily-intelligence";
			let event: PersonalEvent;
			if (dailyIntelligence) {
				const date = shanghaiDate(now);
				event = this.#inbox.enqueue(`daily-intelligence:${date}`, session_id, { ...savedTurn, message: date }, now);
			} else {
				event = this.#inbox.enqueue(`timer:${id}:${due_at}`, session_id, savedTurn, now);
			}
			if (repeat_ms === null) {
				this.#db.prepare("UPDATE schedules SET status = 'fired', last_event_id = ? WHERE id = ?").run(event.id, id);
			} else {
				// Collapse missed windows into one event and keep the original cadence.
				const next = dailyIntelligence
					? nextNineInShanghai(now)
					: due_at + (Math.floor((now - due_at) / repeat_ms) + 1) * repeat_ms;
				this.#db.prepare("UPDATE schedules SET due_at = ?, last_event_id = ? WHERE id = ?").run(next, event.id, id);
			}
		}
		return due.length;
	}

	close(): void {
		this.#db.close();
	}
}
