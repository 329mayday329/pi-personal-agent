// Persists run metadata and owner feedback without duplicating the Pi transcript.

import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { TaskKind } from "./context-engine.ts";
import type { HarnessProfileSnapshot, JavaResearchPreferences } from "./harness-profile.ts";
import type { MemoryReference } from "./long-term-memory.ts";
import type { ToolTrace } from "./runtime-tools.ts";

export type ResearchFeedback = Partial<JavaResearchPreferences>;

export type TraceInput = {
	sessionId: string;
	eventId?: string;
	taskKind: TaskKind;
	preferences: JavaResearchPreferences | null;
	profileVersion?: number;
	profileSnapshot?: HarnessProfileSnapshot;
	toolCalls?: ToolTrace[];
	memoryReferences?: MemoryReference[];
	sourceCount: number;
	startedAt: number;
	elapsedMs: number;
	outcome: string;
};

export type Trajectory = TraceInput & { id: string; feedback: ResearchFeedback | null };

export class TrajectoryStore {
	readonly #db: DatabaseSync;

	constructor(databasePath: string) {
		this.#db = new DatabaseSync(databasePath);
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS trajectories (
				id TEXT PRIMARY KEY, task_kind TEXT NOT NULL, trace TEXT NOT NULL, feedback TEXT
			);
			CREATE INDEX IF NOT EXISTS trajectory_kind ON trajectories(task_kind);
		`);
	}

	record(trace: TraceInput): string {
		const id = randomUUID();
		this.#db.prepare("INSERT INTO trajectories (id, task_kind, trace) VALUES (?, ?, ?)")
			.run(id, trace.taskKind, JSON.stringify(trace));
		return id;
	}

	recent(limit: number): Trajectory[] {
		const rows = this.#db.prepare("SELECT id, trace, feedback FROM trajectories ORDER BY rowid DESC LIMIT ?")
			.all(limit) as TraceRow[];
		return rows.map(trajectoryOf);
	}

	researchLabels(limit: number): { id: string; feedback: ResearchFeedback }[] {
		const rows = this.#db.prepare(`
			SELECT id, feedback FROM trajectories WHERE task_kind = 'java-research' AND feedback IS NOT NULL
			ORDER BY rowid DESC LIMIT ?
		`).all(limit) as { id: string; feedback: string }[];
		return rows.map(({ id, feedback }) => ({ id, feedback: JSON.parse(feedback) as ResearchFeedback }));
	}

	feedback(id: string, feedback: ResearchFeedback): Trajectory | undefined {
		const row = this.#db.prepare(`
			UPDATE trajectories SET feedback = ? WHERE id = ? AND task_kind = 'java-research'
				AND json_extract(trace, '$.outcome') = 'completed'
			RETURNING id, trace, feedback
		`).get(JSON.stringify(feedback), id) as TraceRow | undefined;
		return row === undefined ? undefined : trajectoryOf(row);
	}

	close(): void {
		this.#db.close();
	}
}

type TraceRow = { id: string; trace: string; feedback: string | null };

function trajectoryOf(row: TraceRow): Trajectory {
	// This table stores only serialized trace and feedback objects from this class.
	const trace = JSON.parse(row.trace) as TraceInput;
	const feedback = row.feedback === null ? null : JSON.parse(row.feedback) as ResearchFeedback;
	return { id: row.id, ...trace, feedback };
}
