// Persists sandbox attempts, checkpoint metadata, and their state transitions.

import { DatabaseSync } from "node:sqlite";
import type { SandboxExecution, SandboxRunContext } from "./sandbox-result.ts";

export type SandboxAttemptStatus =
	| "created" | "preparing" | "ready" | "running" | "succeeded" | "failed" | "timed_out"
	| "oom_killed" | "interrupted" | "cleaning" | "destroyed";
export type SandboxAttempt = SandboxRunContext & {
	containerName: string;
	imageDigest: string;
	policyVersion: string;
	commandProfile: "java-maven-test";
	status: SandboxAttemptStatus;
	outcome: string | null;
	execution?: SandboxExecution;
	artifactReferences: string[];
	createdAt: number;
	updatedAt: number;
};
export type SandboxAttemptEvent = { status: SandboxAttemptStatus; occurredAt: number };

export class SandboxExecutionStore {
	readonly #db: DatabaseSync;

	constructor(databasePath: string) {
		this.#db = new DatabaseSync(databasePath);
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS sandbox_attempts (
				attempt_id TEXT PRIMARY KEY, sandbox_id TEXT NOT NULL, test_id TEXT NOT NULL,
				run_id TEXT, workspace_id TEXT NOT NULL, baseline_commit TEXT NOT NULL,
				workspace_digest TEXT NOT NULL, approved_digest TEXT NOT NULL,
				container_name TEXT NOT NULL, image_digest TEXT NOT NULL,
				policy_version TEXT NOT NULL, command_profile TEXT NOT NULL,
				status TEXT NOT NULL, outcome TEXT, execution TEXT, artifact_references TEXT NOT NULL,
				created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS sandbox_attempt_status ON sandbox_attempts(status);
			CREATE TABLE IF NOT EXISTS sandbox_attempt_events (
				id INTEGER PRIMARY KEY AUTOINCREMENT, attempt_id TEXT NOT NULL,
				status TEXT NOT NULL, occurred_at INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS sandbox_attempt_event_id ON sandbox_attempt_events(attempt_id, id);
		`);
	}

	create(context: SandboxRunContext, containerName: string, imageDigest: string, policyVersion: string, now: number): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			this.#db.prepare(`
				INSERT INTO sandbox_attempts (
					attempt_id, sandbox_id, test_id, run_id, workspace_id, baseline_commit,
					workspace_digest, approved_digest, container_name, image_digest,
					policy_version, command_profile, status, artifact_references, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'java-maven-test', 'created', '[]', ?, ?)
			`).run(context.attemptId, context.sandboxId, context.testId, context.runId ?? null, context.workspaceId,
				context.baselineCommit, context.workspaceDigest, context.approvedDigest, containerName, imageDigest,
				policyVersion, now, now);
			this.#db.prepare("INSERT INTO sandbox_attempt_events (attempt_id, status, occurred_at) VALUES (?, 'created', ?)")
				.run(context.attemptId, now);
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	transition(
		attemptId: string, status: SandboxAttemptStatus, now: number, outcome?: string, execution?: SandboxExecution,
	): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			this.#db.prepare(`
				UPDATE sandbox_attempts SET status = ?, outcome = COALESCE(?, outcome),
				execution = COALESCE(?, execution), artifact_references = COALESCE(?, artifact_references),
					updated_at = ? WHERE attempt_id = ?
			`).run(status, outcome ?? null, execution === undefined ? null : JSON.stringify(execution),
				execution === undefined ? null : JSON.stringify(execution.artifactReferences), now, attemptId);
			this.#db.prepare("INSERT INTO sandbox_attempt_events (attempt_id, status, occurred_at) VALUES (?, ?, ?)")
				.run(attemptId, status, now);
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	get(attemptId: string): SandboxAttempt | undefined {
		const row = this.#db.prepare("SELECT * FROM sandbox_attempts WHERE attempt_id = ?")
			.get(attemptId) as SandboxAttemptRow | undefined;
		return row === undefined ? undefined : attemptOf(row);
	}

	history(attemptId: string): SandboxAttemptEvent[] {
		return (this.#db.prepare(`
			SELECT status, occurred_at FROM sandbox_attempt_events WHERE attempt_id = ? ORDER BY id
		`).all(attemptId) as SandboxAttemptEventRow[]).map(({ status, occurred_at }) => ({
			status,
			occurredAt: occurred_at,
		}));
	}

	reconcile(now: number): void {
		const unfinished = this.#db.prepare("SELECT attempt_id, outcome FROM sandbox_attempts WHERE status <> 'destroyed'")
			.all() as { attempt_id: string; outcome: string | null }[];
		for (const attempt of unfinished) {
			if (attempt.outcome === null) this.transition(attempt.attempt_id, "interrupted", now, "interrupted");
			this.transition(attempt.attempt_id, "destroyed", now);
		}
	}

	close(): void {
		this.#db.close();
	}
}

type SandboxAttemptRow = {
	attempt_id: string;
	sandbox_id: string;
	test_id: string;
	run_id: string | null;
	workspace_id: string;
	baseline_commit: string;
	workspace_digest: string;
	approved_digest: string;
	container_name: string;
	image_digest: string;
	policy_version: string;
	command_profile: "java-maven-test";
	status: SandboxAttemptStatus;
	outcome: string | null;
	execution: string | null;
	artifact_references: string;
	created_at: number;
	updated_at: number;
};
type SandboxAttemptEventRow = { status: SandboxAttemptStatus; occurred_at: number };

function attemptOf(row: SandboxAttemptRow): SandboxAttempt {
	return {
		sandboxId: row.sandbox_id,
		attemptId: row.attempt_id,
		testId: row.test_id,
		...(row.run_id === null ? {} : { runId: row.run_id }),
		workspaceId: row.workspace_id,
		baselineCommit: row.baseline_commit,
		workspaceDigest: row.workspace_digest,
		approvedDigest: row.approved_digest,
		containerName: row.container_name,
		imageDigest: row.image_digest,
		policyVersion: row.policy_version,
		commandProfile: row.command_profile,
		status: row.status,
		outcome: row.outcome,
		...(row.execution === null ? {} : { execution: JSON.parse(row.execution) as SandboxExecution }),
		artifactReferences: JSON.parse(row.artifact_references) as string[],
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}
