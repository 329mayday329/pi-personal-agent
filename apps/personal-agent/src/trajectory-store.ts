// Persists run metadata and owner feedback without duplicating the Pi transcript.

import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { TaskKind } from "./context-engine.ts";
import type { HarnessProfileSnapshot, JavaResearchPreferences } from "./harness-profile.ts";
import type { JavaRun, RunReview } from "./java-run-trace.ts";
import type { MemoryReference } from "./long-term-memory.ts";
import type { ToolTrace } from "./runtime-tools.ts";
import type { AppliedPolicy } from "./runtime-policy.ts";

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
	javaRun?: JavaRun;
	taskFingerprint?: string;
	appliedPolicy?: AppliedPolicy;
};

export type Trajectory = TraceInput & { id: string; feedback: ResearchFeedback | null; review?: RunReview };
type DatasetRun = { runId: string; profileVersions: number[]; finalOutcome: string; review: RunReview; run: JavaRun };

export class TrajectoryStore {
	readonly #db: DatabaseSync;

	constructor(databasePath: string) {
		this.#db = new DatabaseSync(databasePath);
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS trajectories (
				id TEXT PRIMARY KEY, task_kind TEXT NOT NULL, trace TEXT NOT NULL, feedback TEXT
			);
			CREATE INDEX IF NOT EXISTS trajectory_kind ON trajectories(task_kind);
			CREATE TABLE IF NOT EXISTS trajectory_reviews (
				run_id TEXT PRIMARY KEY REFERENCES trajectories(id), review TEXT NOT NULL
			);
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

	get(id: string): Trajectory | undefined {
		const row = this.#db.prepare(`
			SELECT id, trace, feedback, review FROM trajectories
			LEFT JOIN trajectory_reviews ON run_id = trajectories.id WHERE id = ?
		`).get(id) as TraceRow | undefined;
		return row === undefined ? undefined : trajectoryOf(row);
	}

	review(id: string, review: RunReview): boolean {
		const result = this.#db.prepare(`
			INSERT INTO trajectory_reviews (run_id, review)
			SELECT id, ? FROM trajectories WHERE id = ? AND json_type(trace, '$.javaRun') = 'object'
			ON CONFLICT(run_id) DO UPDATE SET review = excluded.review
		`).run(JSON.stringify(review), id);
		return result.changes !== 0;
	}

	reviewedJavaRuns(limit: number): Trajectory[] {
		const rows = this.#db.prepare(`
			SELECT id, trace, feedback, review FROM trajectories
			JOIN trajectory_reviews ON run_id = trajectories.id
			WHERE task_kind = 'java-research' ORDER BY trajectories.rowid DESC LIMIT ?
		`).all(limit) as TraceRow[];
		return rows.map(trajectoryOf);
	}

	dataset(limit: number): DatasetRun[] {
		return this.reviewedJavaRuns(limit).flatMap((trace) => trace.javaRun === undefined || trace.review === undefined ? [] : [{
			runId: trace.id,
			profileVersions: trace.profileSnapshot?.profileVersions.map(({ version }) => version) ?? [],
			finalOutcome: trace.outcome,
			review: trace.review,
			run: trace.javaRun,
		}]);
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

type TraceRow = { id: string; trace: string; feedback: string | null; review?: string | null };

function trajectoryOf(row: TraceRow): Trajectory {
	// This table stores only serialized trace and feedback objects from this class.
	const trace = JSON.parse(row.trace) as TraceInput;
	const feedback = row.feedback === null ? null : JSON.parse(row.feedback) as ResearchFeedback;
	const review = row.review == null ? undefined : JSON.parse(row.review) as RunReview;
	return { id: row.id, ...trace, feedback, review };
}
