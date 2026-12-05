// Stores the last durable graph boundary for asynchronous repository analysis.

import type { DatabaseSync } from "node:sqlite";
import type { AdaptiveProgress } from "./adaptive-workflow.ts";
import type { HarnessProfileSnapshot } from "./harness-profile.ts";
import type { MemoryEntry } from "./long-term-memory.ts";
import type { RunTraceCheckpoint } from "./run-trace.ts";
import type { ToolTrace } from "./runtime-tools.ts";

export type AdaptiveCheckpoint = {
	startedAt: number;
	revision: string;
	profile: HarnessProfileSnapshot;
	memories: MemoryEntry[];
	memoryIndexVersion?: number;
	progress: AdaptiveProgress;
	trace: RunTraceCheckpoint;
	toolCalls: ToolTrace[];
	chargedCalls: number;
	peakToolConcurrency: number;
};
type AdaptiveResume = { kind: "planning"; checkpoint: AdaptiveCheckpoint } | { kind: "delivered"; reply: string; traceId: string };

export class AdaptiveCheckpoints {
	readonly #db: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#db = database;
		this.#db.exec(`CREATE TABLE IF NOT EXISTS adaptive_checkpoints (
			event_id TEXT PRIMARY KEY, snapshot TEXT NOT NULL
		)`);
	}

	get(eventId: string): AdaptiveResume | undefined {
		const row = this.#db.prepare("SELECT snapshot FROM adaptive_checkpoints WHERE event_id = ?").get(eventId) as
			| { snapshot: string } | undefined;
		return row && JSON.parse(row.snapshot) as AdaptiveResume;
	}

	save(eventId: string, lease: string, snapshot: AdaptiveResume): void {
		const result = this.#db.prepare(`
			INSERT INTO adaptive_checkpoints (event_id, snapshot)
			SELECT id, ? FROM events WHERE id = ? AND lease = ? AND status = 'running'
			ON CONFLICT (event_id) DO UPDATE SET snapshot = excluded.snapshot
		`).run(JSON.stringify(snapshot), eventId, lease);
		if (result.changes === 0) throw new Error("adaptive_lease_lost");
	}

	remove(eventId: string): void {
		this.#db.prepare("DELETE FROM adaptive_checkpoints WHERE event_id = ?").run(eventId);
	}
}
