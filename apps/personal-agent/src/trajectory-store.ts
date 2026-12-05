// Persists run metadata and owner feedback without duplicating the Pi transcript.

import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { TaskKind } from "./context-engine.ts";
import type { WorkspaceReference } from "./coding-workspace.ts";
import type { HarnessProfileSnapshot, JavaResearchPreferences } from "./harness-profile.ts";
import type { RunReview, TaskRun } from "./run-trace.ts";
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
	/** On-disk field used by runs recorded before other task kinds were supported. */
	javaRun?: TaskRun;
	run?: TaskRun;
	caseId?: string;
	relatedRunId?: string;
	taskFingerprint?: string;
	appliedPolicy?: AppliedPolicy;
	workspace?: WorkspaceReference;
};

export type Trajectory = TraceInput & { id: string; feedback: ResearchFeedback | null; review?: RunReview };
export type MemoryUsage = {
	memoryId: string;
	version: number;
	retrievalCount: number;
	reviewedCount: number;
	acceptedCount: number;
	needsCorrectionCount: number;
	missingEvidenceCount: number;
	correctionCount: number;
	lastUsedAt: number;
};
type DatasetRun = { runId: string; profileVersions: number[]; finalOutcome: string; review: RunReview; run: TaskRun };
export type DatasetQuery = {
	projectId?: string; taskKind?: TaskKind; caseId?: string; minReward?: number; outcome?: string;
	profileVersion?: number; reviewedOnly: boolean; limit: number; offset: number;
};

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
		if (trace.taskKind === "repo-coding" && trace.eventId !== undefined) {
			const existing = this.#db.prepare(`
				SELECT id FROM trajectories WHERE task_kind = 'repo-coding' AND json_extract(trace, '$.eventId') = ?
			`).get(trace.eventId) as { id: string } | undefined;
			if (existing !== undefined) {
				this.#db.exec("BEGIN IMMEDIATE");
				try {
					this.#db.prepare("UPDATE trajectories SET trace = ?, feedback = NULL WHERE id = ?")
						.run(JSON.stringify(trace), existing.id);
					this.#db.prepare("DELETE FROM trajectory_reviews WHERE run_id = ?").run(existing.id);
					this.#db.exec("COMMIT");
					return existing.id;
				} catch (error) {
					this.#db.exec("ROLLBACK");
					throw error;
				}
			}
		}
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
			SELECT id, ? FROM trajectories WHERE id = ? AND
				(json_type(trace, '$.run') = 'object' OR json_type(trace, '$.javaRun') = 'object')
			ON CONFLICT(run_id) DO UPDATE SET review = excluded.review
		`).run(JSON.stringify(review), id);
		return result.changes !== 0;
	}

	reviewedRuns(taskKind: TaskKind, limit: number): Trajectory[] {
		const rows = this.#db.prepare(`
			SELECT id, trace, feedback, review FROM trajectories
			JOIN trajectory_reviews ON run_id = trajectories.id
			WHERE task_kind = ? ORDER BY trajectories.rowid DESC LIMIT ?
		`).all(taskKind, limit) as TraceRow[];
		return rows.map(trajectoryOf);
	}

	/** Aggregates retrieval and reviewed outcome counts for each memory version. */
	memoryUsage(limit: number): MemoryUsage[] {
		const rows = this.#db.prepare(`
			SELECT
				json_extract(reference.value, '$.id') AS memoryId,
				json_extract(reference.value, '$.version') AS version,
				COUNT(*) AS retrievalCount,
				SUM(CASE WHEN review.run_id IS NOT NULL THEN 1 ELSE 0 END) AS reviewedCount,
				SUM(CASE WHEN json_extract(review.review, '$.outcome') = 'accepted' THEN 1 ELSE 0 END) AS acceptedCount,
				SUM(CASE WHEN json_extract(review.review, '$.outcome') = 'needs_correction' THEN 1 ELSE 0 END) AS needsCorrectionCount,
				SUM(CASE WHEN json_extract(review.review, '$.missingEvidence') = 1 THEN 1 ELSE 0 END) AS missingEvidenceCount,
				SUM(CASE WHEN json_extract(review.review, '$.corrections') > 0 THEN 1 ELSE 0 END) AS correctionCount,
				MAX(json_extract(trajectories.trace, '$.startedAt')) AS lastUsedAt
			FROM trajectories
			JOIN json_each(trajectories.trace, '$.memoryReferences') AS reference
			LEFT JOIN trajectory_reviews AS review ON review.run_id = trajectories.id
			GROUP BY memoryId, version
			ORDER BY retrievalCount DESC, lastUsedAt DESC, memoryId, version DESC
			LIMIT ?
		`).all(limit) as MemoryUsageRow[];
		return rows.map((row) => ({
			memoryId: row.memoryId,
			version: Number(row.version),
			retrievalCount: Number(row.retrievalCount),
			reviewedCount: Number(row.reviewedCount),
			acceptedCount: Number(row.acceptedCount),
			needsCorrectionCount: Number(row.needsCorrectionCount),
			missingEvidenceCount: Number(row.missingEvidenceCount),
			correctionCount: Number(row.correctionCount),
			lastUsedAt: Number(row.lastUsedAt),
		}));
	}

	dataset(limit: number): DatasetRun[] {
		return this.reviewedRuns("java-research", limit).flatMap((trace) => trace.run === undefined || trace.review === undefined ? [] : [{
			runId: trace.id,
			profileVersions: trace.profileSnapshot?.profileVersions.map(({ version }) => version) ?? [],
			finalOutcome: trace.outcome,
			review: trace.review,
			run: trace.run,
		}]);
	}

	exportRuns(query: DatasetQuery) {
		const rows = this.#db.prepare(`
			SELECT id, trace, feedback, review FROM trajectories
			LEFT JOIN trajectory_reviews ON run_id = id
			WHERE (json_type(trace, '$.run') = 'object' OR json_type(trace, '$.javaRun') = 'object')
				AND (? IS NULL OR json_extract(trace, '$.profileSnapshot.projectId') = ?)
				AND (? IS NULL OR task_kind = ?)
				AND (? IS NULL OR json_extract(trace, '$.caseId') = ?)
				AND (? IS NULL OR json_extract(trace, '$.outcome') = ?)
				AND (? IS NULL OR json_extract(review, '$.reward') >= ?)
				AND (? = 0 OR review IS NOT NULL)
				AND (? IS NULL OR EXISTS (
					SELECT 1 FROM json_each(trace, '$.profileSnapshot.profileVersions') AS profile
					WHERE json_extract(profile.value, '$.version') = ?
				))
			ORDER BY trajectories.rowid DESC LIMIT ? OFFSET ?
		`).all(query.projectId ?? null, query.projectId ?? null, query.taskKind ?? null, query.taskKind ?? null,
			query.caseId ?? null, query.caseId ?? null, query.outcome ?? null, query.outcome ?? null,
			query.minReward ?? null, query.minReward ?? null, Number(query.reviewedOnly), query.profileVersion ?? null, query.profileVersion ?? null,
			query.limit, query.offset) as TraceRow[];
		return rows.map(trajectoryOf).map((trace) => ({
			runId: trace.id,
			projectId: trace.profileSnapshot?.projectId ?? null,
			taskKind: trace.taskKind,
			caseId: trace.caseId ?? null,
			parentRunId: trace.relatedRunId ?? null,
			profileCaptured: trace.profileSnapshot !== undefined,
			profileVersions: trace.profileSnapshot?.profileVersions.map(({ version }) => version) ?? [],
			feedback: trace.review ?? null,
			reward: trace.review?.reward ?? null,
			preferences: trace.feedback,
			finalOutcome: trace.outcome,
			elapsedMs: trace.elapsedMs,
			workspace: trace.workspace ?? null,
			run: trace.run,
		}));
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
type MemoryUsageRow = Omit<MemoryUsage,
	"version" | "retrievalCount" | "reviewedCount" | "acceptedCount" | "needsCorrectionCount" |
	"missingEvidenceCount" | "correctionCount" | "lastUsedAt"> & {
	version: number | bigint;
	retrievalCount: number | bigint;
	reviewedCount: number | bigint;
	acceptedCount: number | bigint;
	needsCorrectionCount: number | bigint;
	missingEvidenceCount: number | bigint;
	correctionCount: number | bigint;
	lastUsedAt: number | bigint;
};

function trajectoryOf(row: TraceRow): Trajectory {
	// This table stores only serialized trace and feedback objects from this class.
	const trace = JSON.parse(row.trace) as TraceInput;
	const feedback = row.feedback === null ? null : JSON.parse(row.feedback) as ResearchFeedback;
	const review = row.review == null ? undefined : JSON.parse(row.review) as RunReview;
	const run = trace.run ?? trace.javaRun;
	return { id: row.id, ...trace, run, javaRun: trace.taskKind === "java-research" ? run : undefined, feedback, review };
}
