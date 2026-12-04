// Persists immutable harness profile versions, candidate reviews, and deployments.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Evaluation } from "./evaluator.ts";
import type {
	HarnessProfileConfig,
	HarnessProfileVersion,
	ProfileCandidateStatus,
	ProfileReference,
	ProfileScope,
} from "./harness-profile.ts";

export type ProfileCandidate = {
	status: ProfileCandidateStatus;
	baseVersion: number | null;
	trainingIds: string[];
	heldOutIds: string[];
	evaluation: Evaluation;
};

export type ProfileRecord = {
	profile: HarnessProfileVersion;
	candidate: ProfileCandidate;
};

export type NewProfileCandidate = {
	source?: "user";
	scope: ProfileScope;
	config: HarnessProfileConfig;
	parentVersions: ProfileReference[];
	baseVersion: number | null;
	trainingIds: string[];
	heldOutIds: string[];
	evaluation: Evaluation;
	createdAt: number;
};

type ProfileRow = {
	version: number;
	profile_id: string;
	schema_version: number;
	scope_kind: ProfileScope["kind"];
	scope_key: string;
	parent_versions: string;
	config: string;
	provenance: string;
	created_at: number;
	status: ProfileCandidateStatus;
	base_version: number | null;
	training_ids: string;
	held_out_ids: string;
	evaluation: string;
};

export class ProfileStore {
	readonly #db: DatabaseSync;

	constructor(database: DatabaseSync) {
		this.#db = database;
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS harness_profiles (
				version INTEGER PRIMARY KEY,
				profile_id TEXT NOT NULL,
				schema_version INTEGER NOT NULL,
				scope_kind TEXT NOT NULL,
				scope_key TEXT NOT NULL,
				parent_versions TEXT NOT NULL,
				config TEXT NOT NULL,
				provenance TEXT NOT NULL,
				created_at INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS harness_profile_scope ON harness_profiles(scope_kind, scope_key, version);
			CREATE TABLE IF NOT EXISTS profile_candidates (
				version INTEGER PRIMARY KEY REFERENCES harness_profiles(version),
				status TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'rejected')),
				base_version INTEGER,
				training_ids TEXT NOT NULL,
				held_out_ids TEXT NOT NULL,
				evaluation TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS profile_deployments (
				scope_kind TEXT NOT NULL,
				scope_key TEXT NOT NULL,
				active_version INTEGER,
				previous_version INTEGER,
				deployed_at INTEGER NOT NULL,
				PRIMARY KEY(scope_kind, scope_key)
			);
			CREATE TABLE IF NOT EXISTS profile_scope_migrations (id INTEGER PRIMARY KEY);
		`);
		this.#migrateProjectTaskScopes();
	}

	#migrateProjectTaskScopes(): void {
		if (this.#db.prepare("SELECT id FROM profile_scope_migrations WHERE id = 1").get() !== undefined) return;
		const rows = this.#db.prepare(`
			SELECT scope_key FROM harness_profiles WHERE scope_kind = 'project-task'
			UNION SELECT scope_key FROM profile_deployments WHERE scope_kind = 'project-task'
		`).all() as { scope_key: string }[];
		const moves = rows.map(({ scope_key }, index) => ({
			current: scope_key,
			temporary: `scope-migration:${randomUUID()}:${index}`,
			next: projectTaskScopeKey(scope_key, "repo-research"),
		}));
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			for (const { current, temporary } of moves) {
				this.#db.prepare("UPDATE harness_profiles SET scope_key = ? WHERE scope_kind = 'project-task' AND scope_key = ?")
					.run(temporary, current);
				this.#db.prepare("UPDATE profile_deployments SET scope_key = ? WHERE scope_kind = 'project-task' AND scope_key = ?")
					.run(temporary, current);
			}
			for (const { temporary, next } of moves) {
				this.#db.prepare("UPDATE harness_profiles SET scope_key = ? WHERE scope_kind = 'project-task' AND scope_key = ?")
					.run(next, temporary);
				this.#db.prepare("UPDATE profile_deployments SET scope_key = ? WHERE scope_kind = 'project-task' AND scope_key = ?")
					.run(next, temporary);
			}
			this.#db.prepare("INSERT INTO profile_scope_migrations (id) VALUES (1)").run();
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	active(scope: ProfileScope): ProfileRecord | null {
		const row = this.#db.prepare(`
			SELECT harness_profiles.*, profile_candidates.status, profile_candidates.base_version,
				profile_candidates.training_ids, profile_candidates.held_out_ids, profile_candidates.evaluation
			FROM profile_deployments
			JOIN harness_profiles ON harness_profiles.version = profile_deployments.active_version
			JOIN profile_candidates ON profile_candidates.version = harness_profiles.version
			WHERE profile_deployments.scope_kind = ? AND profile_deployments.scope_key = ?
		`).get(scope.kind, scopeKey(scope)) as ProfileRow | undefined;
		return row === undefined ? null : recordOf(row);
	}

	history(scope: ProfileScope): ProfileRecord[] {
		const rows = this.#db.prepare(`
			SELECT harness_profiles.*, profile_candidates.status, profile_candidates.base_version,
				profile_candidates.training_ids, profile_candidates.held_out_ids, profile_candidates.evaluation
			FROM harness_profiles JOIN profile_candidates ON profile_candidates.version = harness_profiles.version
			WHERE harness_profiles.scope_kind = ? AND harness_profiles.scope_key = ?
			ORDER BY harness_profiles.version DESC LIMIT 20
		`).all(scope.kind, scopeKey(scope)) as ProfileRow[];
		return rows.map(recordOf);
	}

	createCandidate(input: NewProfileCandidate): ProfileRecord {
		const experiment = input.evaluation.contextExperiment ?? input.evaluation.policyExperiment;
		const provenance: HarnessProfileVersion["provenance"] = input.source === "user" ? { source: "user" } : experiment === undefined
			? { source: "evolution", trajectoryIds: [...input.trainingIds, ...input.heldOutIds] }
			: { source: "evolution", trajectoryIds: input.trainingIds, evaluationRunId: experiment.id };
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const result = this.#db.prepare(`
				INSERT INTO harness_profiles (
					profile_id, schema_version, scope_kind, scope_key, parent_versions, config, provenance, created_at
				) VALUES (?, 1, ?, ?, ?, ?, ?, ?)
			`).run(
				profileId(input.scope),
				input.scope.kind,
				scopeKey(input.scope),
				JSON.stringify(input.parentVersions),
				JSON.stringify(input.config),
				JSON.stringify(provenance),
				input.createdAt,
			);
			const version = Number(result.lastInsertRowid);
			const status: ProfileCandidateStatus = input.source === "user" ? "approved" : input.evaluation.passed ? "proposed" : "rejected";
			this.#db.prepare(`
				INSERT INTO profile_candidates (version, status, base_version, training_ids, held_out_ids, evaluation)
				VALUES (?, ?, ?, ?, ?, ?)
			`).run(
				version,
				status,
				input.baseVersion,
				JSON.stringify(input.trainingIds),
				JSON.stringify(input.heldOutIds),
				JSON.stringify(input.evaluation),
			);
			if (input.source === "user") this.#setDeployment(input.scope, version, input.createdAt);
			this.#db.exec("COMMIT");
			return {
				profile: {
					profileId: profileId(input.scope),
					version,
					schemaVersion: 1,
					scope: input.scope,
					parentVersions: input.parentVersions,
					config: input.config,
					provenance,
					createdAt: input.createdAt,
				},
				candidate: {
					status,
					baseVersion: input.baseVersion,
					trainingIds: input.trainingIds,
					heldOutIds: input.heldOutIds,
					evaluation: input.evaluation,
				},
			};
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	get(scope: ProfileScope, version: number): ProfileRecord | null {
		const row = this.#db.prepare(`
			SELECT harness_profiles.*, profile_candidates.status, profile_candidates.base_version,
				profile_candidates.training_ids, profile_candidates.held_out_ids, profile_candidates.evaluation
			FROM harness_profiles JOIN profile_candidates ON profile_candidates.version = harness_profiles.version
			WHERE harness_profiles.scope_kind = ? AND harness_profiles.scope_key = ? AND harness_profiles.version = ?
		`).get(scope.kind, scopeKey(scope), version) as ProfileRow | undefined;
		return row === undefined ? null : recordOf(row);
	}

	approve(scope: ProfileScope, version: number, now: number): boolean {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const candidate = this.get(scope, version);
			if (candidate === null || !candidate.candidate.evaluation.passed) {
				this.#db.exec("COMMIT");
				return false;
			}
			if (candidate.candidate.status === "rejected") {
				this.#db.exec("COMMIT");
				return false;
			}
			this.#db.prepare("UPDATE profile_candidates SET status = 'approved' WHERE version = ?").run(version);
			this.#setDeployment(scope, version, now);
			this.#db.exec("COMMIT");
			return true;
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	deploy(scope: ProfileScope, version: number | null, now: number): boolean {
		if (version !== null) {
			const candidate = this.get(scope, version);
			if (candidate === null || candidate.candidate.status !== "approved") return false;
		}
		this.#setDeployment(scope, version, now);
		return true;
	}

	importLegacy(record: ProfileRecord): void {
		const { profile, candidate } = record;
		this.#db.prepare(`
			INSERT OR IGNORE INTO harness_profiles (
				version, profile_id, schema_version, scope_kind, scope_key, parent_versions, config, provenance, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		`).run(
			profile.version,
			profile.profileId,
			profile.schemaVersion,
			profile.scope.kind,
			scopeKey(profile.scope),
			JSON.stringify(profile.parentVersions),
			JSON.stringify(profile.config),
			JSON.stringify(profile.provenance),
			profile.createdAt,
		);
		this.#db.prepare(`
			INSERT OR IGNORE INTO profile_candidates (version, status, base_version, training_ids, held_out_ids, evaluation)
			VALUES (?, ?, ?, ?, ?, ?)
		`).run(
			profile.version,
			candidate.status,
			candidate.baseVersion,
			JSON.stringify(candidate.trainingIds),
			JSON.stringify(candidate.heldOutIds),
			JSON.stringify(candidate.evaluation),
		);
	}

	importLegacyDeployment(scope: ProfileScope, version: number, now: number): void {
		this.#db.prepare(`
			INSERT INTO profile_deployments (scope_kind, scope_key, active_version, previous_version, deployed_at)
			VALUES (?, ?, ?, NULL, ?) ON CONFLICT(scope_kind, scope_key) DO NOTHING
		`).run(scope.kind, scopeKey(scope), version, now);
	}

	#setDeployment(scope: ProfileScope, version: number | null, now: number): void {
		this.#db.prepare(`
			INSERT INTO profile_deployments (scope_kind, scope_key, active_version, previous_version, deployed_at)
			VALUES (?, ?, ?, NULL, ?)
			ON CONFLICT(scope_kind, scope_key) DO UPDATE SET
				previous_version = profile_deployments.active_version,
				active_version = excluded.active_version,
				deployed_at = excluded.deployed_at
		`).run(scope.kind, scopeKey(scope), version, now);
	}
}

function scopeKey(scope: ProfileScope): string {
	switch (scope.kind) {
		case "global":
			return "*";
		case "user":
			return scope.userId;
		case "task":
			return scope.taskKind;
		case "project":
			return scope.projectId;
		case "project-task":
			return projectTaskScopeKey(scope.projectId, scope.taskKind);
	}
}

function profileId(scope: ProfileScope): string {
	if (scope.kind === "project-task" && scope.taskKind === "repo-research") return `${scope.kind}:${scope.projectId}`;
	return `${scope.kind}:${scopeKey(scope)}`;
}

function projectTaskScopeKey(projectId: string, taskKind: string): string {
	return `${projectId.length}:${projectId}:${taskKind}`;
}

function projectTaskScopeOf(scopeKeyValue: string): ProfileScope {
	const separator = scopeKeyValue.indexOf(":");
	const projectIdLength = Number(scopeKeyValue.slice(0, separator));
	const projectIdStart = separator + 1;
	const taskKindStart = projectIdStart + projectIdLength + 1;
	return {
		kind: "project-task",
		projectId: scopeKeyValue.slice(projectIdStart, taskKindStart - 1),
		taskKind: scopeKeyValue.slice(taskKindStart),
	};
}

function recordOf(row: ProfileRow): ProfileRecord {
	const scope: ProfileScope = (() => {
		switch (row.scope_kind) {
			case "global":
				return { kind: "global" };
			case "user":
				return { kind: "user", userId: row.scope_key };
			case "task":
				return { kind: "task", taskKind: row.scope_key };
			case "project":
				return { kind: "project", projectId: row.scope_key };
			case "project-task":
				return projectTaskScopeOf(row.scope_key);
		}
	})();
	return {
		profile: {
			profileId: row.profile_id,
			version: row.version,
			schemaVersion: row.schema_version as 1,
			scope,
			parentVersions: JSON.parse(row.parent_versions) as ProfileReference[],
			config: JSON.parse(row.config) as HarnessProfileConfig,
			provenance: JSON.parse(row.provenance) as HarnessProfileVersion["provenance"],
			createdAt: row.created_at,
		},
		candidate: {
			status: row.status,
			baseVersion: row.base_version,
			trainingIds: JSON.parse(row.training_ids) as string[],
			heldOutIds: JSON.parse(row.held_out_ids) as string[],
			evaluation: JSON.parse(row.evaluation) as Evaluation,
		},
	};
}
