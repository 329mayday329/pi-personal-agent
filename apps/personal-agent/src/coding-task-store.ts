// Persists Repo Coding plans, role steps and their test-approval handoffs.

import type { DatabaseSync } from "node:sqlite";
import type { RunTraceCheckpoint } from "./run-trace.ts";
import type { SandboxExecutionSummary } from "./sandbox-result.ts";
import type { CodingPlanTask, CodingRole } from "./task-graph.ts";

export type CodingStepStatus = "pending" | "running" | "waiting_approval" | "completed" | "blocked" | "superseded";
export type CodingTestOutcome = "passed" | "failed" | "no_tests" | "interrupted";
export type CodingStep = CodingPlanTask & {
	planRevision: number;
	inputRevision: string | null;
	status: CodingStepStatus;
	result: unknown;
	updatedAt: number;
};
export type CodingPlan = { revision: number; cause: string; inputRevision: string; steps: CodingStep[] };
export type CodingTestApproval = {
	testId: string;
	eventId: string;
	runId: string;
	workspaceId: string;
	planRevision: number;
	stepId: string;
	digest: string;
};

export class CodingTaskStore {
	readonly #db: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#db = database;
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS coding_plans (
				run_id TEXT NOT NULL,
				revision INTEGER NOT NULL,
				cause TEXT NOT NULL,
				input_revision TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				PRIMARY KEY (run_id, revision)
			);
			CREATE TABLE IF NOT EXISTS coding_steps (
				run_id TEXT NOT NULL,
				plan_revision INTEGER NOT NULL,
				step_id TEXT NOT NULL,
				role TEXT NOT NULL,
				objective TEXT NOT NULL,
				depends_on TEXT NOT NULL,
				input_revision TEXT,
				status TEXT NOT NULL,
				result TEXT,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (run_id, plan_revision, step_id)
			);
			CREATE INDEX IF NOT EXISTS coding_steps_status ON coding_steps(run_id, status, plan_revision);
			CREATE TABLE IF NOT EXISTS coding_test_approvals (
				test_id TEXT PRIMARY KEY,
				event_id TEXT NOT NULL,
				run_id TEXT NOT NULL,
				workspace_id TEXT NOT NULL,
				plan_revision INTEGER NOT NULL,
				step_id TEXT NOT NULL,
				digest TEXT NOT NULL,
				status TEXT NOT NULL,
				created_at INTEGER NOT NULL
			);
			CREATE TABLE IF NOT EXISTS coding_trace_checkpoints (
				run_id TEXT PRIMARY KEY,
				checkpoint TEXT NOT NULL,
				updated_at INTEGER NOT NULL
			);
		`);
	}

	traceCheckpoint(runId: string): RunTraceCheckpoint | undefined {
		const row = this.#db.prepare("SELECT checkpoint FROM coding_trace_checkpoints WHERE run_id = ?")
			.get(runId) as { checkpoint: string } | undefined;
		return row === undefined ? undefined : JSON.parse(row.checkpoint) as RunTraceCheckpoint;
	}

	saveTraceCheckpoint(eventId: string, lease: string, runId: string, checkpoint: RunTraceCheckpoint, now: number): void {
		const result = this.#db.prepare(`
			INSERT INTO coding_trace_checkpoints (run_id, checkpoint, updated_at)
			SELECT ?, ?, ? WHERE EXISTS (
				SELECT 1 FROM events WHERE id = ? AND lease = ? AND status = 'running'
			)
			ON CONFLICT(run_id) DO UPDATE SET checkpoint = excluded.checkpoint, updated_at = excluded.updated_at
			WHERE EXISTS (SELECT 1 FROM events WHERE id = ? AND lease = ? AND status = 'running')
		`).run(runId, JSON.stringify(checkpoint), now, eventId, lease, eventId, lease);
		if (result.changes !== 1) throw new Error("coding_run_lease_lost");
	}

	latest(runId: string): CodingPlan | undefined {
		const plan = this.#db.prepare(`
			SELECT revision, cause, input_revision FROM coding_plans WHERE run_id = ? ORDER BY revision DESC LIMIT 1
		`).get(runId) as { revision: number; cause: string; input_revision: string } | undefined;
		return plan === undefined ? undefined : {
			revision: plan.revision,
			cause: plan.cause,
			inputRevision: plan.input_revision,
			steps: this.steps(runId).filter((step) => step.planRevision === plan.revision),
		};
	}

	steps(runId: string): CodingStep[] {
		const rows = this.#db.prepare(`
			SELECT plan_revision, step_id, role, objective, depends_on, input_revision, status, result, updated_at
			FROM coding_steps WHERE run_id = ? ORDER BY plan_revision, rowid
		`).all(runId) as CodingStepRow[];
		return rows.map((row) => ({
			planRevision: row.plan_revision,
			id: row.step_id,
			role: row.role,
			objective: row.objective,
			dependsOn: JSON.parse(row.depends_on) as string[],
			inputRevision: row.input_revision,
			status: row.status,
			result: row.result === null ? null : JSON.parse(row.result) as unknown,
			updatedAt: row.updated_at,
		}));
	}

	completed(runId: string): CodingStep[] {
		return this.steps(runId).filter((step) => step.status === "completed");
	}

	executed(runId: string): Set<string> {
		return new Set(this.steps(runId).map((step) => step.id));
	}

	savePlan(
		eventId: string, lease: string, runId: string, revision: number, cause: string,
		inputRevision: string, tasks: CodingPlanTask[], now: number,
	): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const inserted = this.#db.prepare(`
				INSERT INTO coding_plans (run_id, revision, cause, input_revision, created_at)
				SELECT ?, ?, ?, ?, ? WHERE EXISTS (
					SELECT 1 FROM events WHERE id = ? AND lease = ? AND status = 'running'
				)
			`).run(runId, revision, cause, inputRevision, now, eventId, lease);
			if (inserted.changes !== 1) throw new Error("coding_run_lease_lost");
			this.#db.prepare(`
				UPDATE coding_steps SET status = 'superseded', updated_at = ?
				WHERE run_id = ? AND status IN ('pending', 'running', 'blocked')
			`).run(now, runId);
			for (const task of tasks) {
				this.#db.prepare(`
					INSERT INTO coding_steps
					(run_id, plan_revision, step_id, role, objective, depends_on, status, updated_at)
					VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
				`).run(runId, revision, task.id, task.role, task.objective, JSON.stringify(task.dependsOn), now);
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	recoverRunning(eventId: string, lease: string, runId: string, now: number): void {
		this.#db.prepare(`
			UPDATE coding_steps SET status = 'pending', updated_at = ?
			WHERE run_id = ? AND status = 'running'
				AND EXISTS (SELECT 1 FROM events WHERE id = ? AND lease = ? AND status = 'running')
		`).run(now, runId, eventId, lease);
	}

	startStep(
		eventId: string, lease: string, runId: string, revision: number, stepId: string, inputRevision: string, now: number,
	): void {
		const result = this.#db.prepare(`
			UPDATE coding_steps SET status = 'running', input_revision = ?, result = NULL, updated_at = ?
			WHERE run_id = ? AND plan_revision = ? AND step_id = ? AND status = 'pending'
				AND EXISTS (SELECT 1 FROM events WHERE id = ? AND lease = ? AND status = 'running')
		`).run(inputRevision, now, runId, revision, stepId, eventId, lease);
		if (result.changes !== 1) throw new Error("coding_step_not_pending");
	}

	finishStep(
		eventId: string, lease: string, runId: string, revision: number, stepId: string,
		status: "completed" | "blocked", resultValue: unknown, now: number,
	): void {
		const result = this.#db.prepare(`
			UPDATE coding_steps SET status = ?, result = ?, updated_at = ?
			WHERE run_id = ? AND plan_revision = ? AND step_id = ? AND status = 'running'
				AND EXISTS (SELECT 1 FROM events WHERE id = ? AND lease = ? AND status = 'running')
		`).run(status, JSON.stringify(resultValue), now, runId, revision, stepId, eventId, lease);
		if (result.changes !== 1) throw new Error("coding_step_lease_lost");
	}

	invalidateStep(
		eventId: string, lease: string, runId: string, revision: number, stepId: string, resultValue: unknown, now: number,
	): void {
		const result = this.#db.prepare(`
			UPDATE coding_steps SET status = 'blocked', result = ?, updated_at = ?
			WHERE run_id = ? AND plan_revision = ? AND step_id = ? AND status = 'completed'
				AND EXISTS (SELECT 1 FROM events WHERE id = ? AND lease = ? AND status = 'running')
		`).run(JSON.stringify(resultValue), now, runId, revision, stepId, eventId, lease);
		if (result.changes !== 1) throw new Error("coding_step_lease_lost");
	}

	awaitForTest(
		eventId: string, lease: string, runId: string, workspaceId: string, revision: number, stepId: string,
		testId: string, digest: string, selection: { module: string; test: string }, now: number,
	): void {
		const result = this.#db.prepare(`
			UPDATE coding_steps SET status = 'waiting_approval',
				result = ?, updated_at = ?
			WHERE run_id = ? AND plan_revision = ? AND step_id = ? AND status = 'running'
				AND EXISTS (SELECT 1 FROM events WHERE id = ? AND lease = ? AND status = 'running')
		`).run(JSON.stringify({ kind: "test_approval", testId, digest, selection }), now, runId, revision, stepId, eventId, lease);
		if (result.changes !== 1) throw new Error("coding_step_lease_lost");
		this.#db.prepare(`
			INSERT INTO coding_test_approvals
			(test_id, event_id, run_id, workspace_id, plan_revision, step_id, digest, status, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
		`).run(testId, eventId, runId, workspaceId, revision, stepId, digest, now);
	}

	approval(testId: string): CodingTestApproval | undefined {
		const row = this.#db.prepare(`
			SELECT test_id, event_id, run_id, workspace_id, plan_revision, step_id, digest
			FROM coding_test_approvals WHERE test_id = ? AND status = 'pending'
		`).get(testId) as CodingTestApprovalRow | undefined;
		return row && {
			testId: row.test_id,
			eventId: row.event_id,
			runId: row.run_id,
			workspaceId: row.workspace_id,
			planRevision: row.plan_revision,
			stepId: row.step_id,
			digest: row.digest,
		};
	}

	finishApproval(
		approval: CodingTestApproval, outcome: CodingTestOutcome, now: number, sandbox?: SandboxExecutionSummary,
	): void {
		const status = outcome === "passed" ? "completed" : "blocked";
		const previous = this.#db.prepare(`
			SELECT result FROM coding_steps WHERE run_id = ? AND plan_revision = ? AND step_id = ? AND status = 'waiting_approval'
		`).get(approval.runId, approval.planRevision, approval.stepId) as { result: string | null } | undefined;
		const selection = previous?.result === null || previous === undefined
			? undefined
			: (JSON.parse(previous.result) as { selection?: { module: string; test: string } }).selection;
		const result = this.#db.prepare(`
			UPDATE coding_steps SET status = ?, result = ?, updated_at = ?
			WHERE run_id = ? AND plan_revision = ? AND step_id = ? AND status = 'waiting_approval'
		`).run(status, JSON.stringify({ kind: "test_result", outcome, testId: approval.testId, digest: approval.digest, selection,
			...(sandbox === undefined ? {} : { sandbox }) }), now,
			approval.runId, approval.planRevision, approval.stepId);
		if (result.changes !== 1) throw new Error("coding_test_step_not_waiting");
		this.#db.prepare("UPDATE coding_test_approvals SET status = ? WHERE test_id = ?")
			.run(outcome, approval.testId);
	}
}

type CodingStepRow = {
	plan_revision: number;
	step_id: string;
	role: CodingRole;
	objective: string;
	depends_on: string;
	input_revision: string | null;
	status: CodingStepStatus;
	result: string | null;
	updated_at: number;
};

type CodingTestApprovalRow = {
	test_id: string;
	event_id: string;
	run_id: string;
	workspace_id: string;
	plan_revision: number;
	step_id: string;
	digest: string;
};
