// Stores the durable identity and pinned execution state of each repository coding run.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { HarnessProfileSnapshot } from "./harness-profile.ts";
import type { WorkspaceReference } from "./coding-workspace.ts";

export type CodingRunStatus = "queued" | "running" | "awaiting_approval" | "completed" | "failed";
export type CodingRun = {
	eventId: string;
	runId: string;
	workspaceId: string;
	projectId: string;
	status: CodingRunStatus;
	baseRevision: string | null;
	currentRevision: string | null;
	profileSnapshot: HarnessProfileSnapshot | null;
	createdAt: number;
	updatedAt: number;
};

export class CodingRunStore {
	readonly #db: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#db = database;
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS coding_runs (
				event_id TEXT PRIMARY KEY REFERENCES events(id),
				run_id TEXT NOT NULL UNIQUE,
				workspace_id TEXT NOT NULL UNIQUE,
				project_id TEXT NOT NULL,
				status TEXT NOT NULL,
				base_revision TEXT,
				current_revision TEXT,
				profile_snapshot TEXT,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS coding_runs_status ON coding_runs(status, updated_at);
		`);
	}

	allocate(eventId: string, projectId: string, workspaceId: string, now: number): CodingRun {
		this.#db.prepare(`
			INSERT INTO coding_runs (event_id, run_id, workspace_id, project_id, status, created_at, updated_at)
			VALUES (?, ?, ?, ?, 'queued', ?, ?)
		`).run(eventId, randomUUID(), workspaceId, projectId, now, now);
		return this.byEvent(eventId)!;
	}

	byEvent(eventId: string): CodingRun | undefined {
		const row = this.#db.prepare("SELECT * FROM coding_runs WHERE event_id = ?").get(eventId) as CodingRunRow | undefined;
		return row && codingRunOf(row);
	}

	get(runId: string): CodingRun | undefined {
		const row = this.#db.prepare("SELECT * FROM coding_runs WHERE run_id = ?").get(runId) as CodingRunRow | undefined;
		return row && codingRunOf(row);
	}

	setWorkspace(eventId: string, lease: string, workspace: WorkspaceReference, now: number): void {
		const result = this.#db.prepare(`
			UPDATE coding_runs SET base_revision = COALESCE(base_revision, ?),
				current_revision = COALESCE(current_revision, ?), updated_at = ?
			WHERE event_id = ? AND workspace_id = ?
				AND EXISTS (SELECT 1 FROM events WHERE id = ? AND lease = ? AND status = 'running')
		`).run(workspace.baseline, workspace.baseline, now, eventId, workspace.id, eventId, lease);
		if (result.changes !== 1) throw new Error("coding_run_lease_lost");
	}

	pinProfile(eventId: string, lease: string, profile: HarnessProfileSnapshot, now: number): HarnessProfileSnapshot {
		const result = this.#db.prepare(`
			UPDATE coding_runs SET profile_snapshot = COALESCE(profile_snapshot, ?), updated_at = ?
			WHERE event_id = ? AND EXISTS (SELECT 1 FROM events WHERE id = ? AND lease = ? AND status = 'running')
		`).run(JSON.stringify(profile), now, eventId, eventId, lease);
		if (result.changes !== 1) throw new Error("coding_run_lease_lost");
		return this.byEvent(eventId)!.profileSnapshot!;
	}

	setStatus(eventId: string, status: CodingRunStatus, now: number): void {
		this.#db.prepare("UPDATE coding_runs SET status = ?, updated_at = ? WHERE event_id = ?").run(status, now, eventId);
	}
}

type CodingRunRow = {
	event_id: string;
	run_id: string;
	workspace_id: string;
	project_id: string;
	status: CodingRunStatus;
	base_revision: string | null;
	current_revision: string | null;
	profile_snapshot: string | null;
	created_at: number;
	updated_at: number;
};

function codingRunOf(row: CodingRunRow): CodingRun {
	return {
		eventId: row.event_id,
		runId: row.run_id,
		workspaceId: row.workspace_id,
		projectId: row.project_id,
		status: row.status,
		baseRevision: row.base_revision,
		currentRevision: row.current_revision,
		profileSnapshot: row.profile_snapshot === null ? null : JSON.parse(row.profile_snapshot) as HarnessProfileSnapshot,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}
