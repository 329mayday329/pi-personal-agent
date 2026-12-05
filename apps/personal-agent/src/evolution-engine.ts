// Proposes, evaluates, and deploys immutable harness profile versions.

import { DatabaseSync } from "node:sqlite";
import { type Evaluation, evaluatePreferences, RESEARCH_KEYS } from "./evaluator.ts";
import {
	configForJavaResearch,
	javaResearchFromConfig,
	mergeProfileConfigs,
	OWNER_PROFILE_ID,
	type HarnessProfileConfig,
	type HarnessProfileSnapshot,
	type HarnessProfileVersion,
	type JavaResearchPreferences,
	type ProfileReference,
	type ProfileScope,
} from "./harness-profile.ts";
import { ExpiringLruCache } from "./memory-cache.ts";
import type { ContextExperiment, ResearchTaskKind } from "./java-context-experiment.ts";
import type { PolicyExperiment } from "./policy-evolution.ts";
import { ProfileStore, type ProfileRecord } from "./profile-store.ts";
import type { ResearchFeedback, TrajectoryStore } from "./trajectory-store.ts";

const TRAINING_RUNS = 20;
const HELD_OUT_RUNS = 10;
const PROFILE_CACHE_CAPACITY = 256;
const PROFILE_CACHE_TTL_MS = 300_000;
const JAVA_RESEARCH_SCOPE: ProfileScope = { kind: "task", taskKind: "java-research" };
const BASELINE: JavaResearchPreferences = {
	architectureFirst: false,
	traceCalls: false,
	conciseCode: false,
	interviewSummary: false,
};

type LegacyProposal = {
	baseVersion: number | null;
	profile: JavaResearchPreferences;
	trainingIds: string[];
	heldOutIds: string[];
	evaluation: Evaluation;
};

type LegacyProfileRow = { version: number; created_at: number; proposal: string };

type LegacySelectionRow = { version: number | null };

export type EvolutionResult =
	| { kind: "insufficient_feedback"; available: number }
	| { kind: "unchanged" }
	| { kind: "proposed"; candidate: ProfileRecord }
	| { kind: "rejected"; candidate: ProfileRecord };

export class EvolutionEngine {
	readonly #db: DatabaseSync;
	readonly #trajectories: TrajectoryStore;
	readonly #profiles: ProfileStore;
	readonly #profileCache = new ExpiringLruCache<HarnessProfileSnapshot>(PROFILE_CACHE_CAPACITY, PROFILE_CACHE_TTL_MS);

	constructor(databasePath: string, trajectories: TrajectoryStore) {
		this.#trajectories = trajectories;
		this.#db = new DatabaseSync(databasePath);
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS profiles (
				version INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, proposal TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS profile_selection (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER);
			INSERT INTO profile_selection (id, version) VALUES (1, NULL) ON CONFLICT(id) DO NOTHING;
		`);
		this.#profiles = new ProfileStore(this.#db);
		this.#migrateLegacyProfiles();
	}

	active(scope: ProfileScope = JAVA_RESEARCH_SCOPE): ProfileRecord | null {
		return this.#profiles.active(scope);
	}

	history(scope: ProfileScope = JAVA_RESEARCH_SCOPE): ProfileRecord[] {
		return this.#profiles.history(scope);
	}

	saveProfile(scope: ProfileScope, config: HarnessProfileConfig, expectedVersion: number | null, now: number): ProfileRecord | undefined {
		const current = this.active(scope);
		if ((current?.profile.version ?? null) !== expectedVersion) return undefined;
		const saved = this.#profiles.createCandidate({
			source: "user", scope, config, baseVersion: expectedVersion,
			parentVersions: current === null ? [] : [referenceOf(current.profile)],
			trainingIds: [], heldOutIds: [], evaluation: { passed: true, scores: [] }, createdAt: now,
		});
		this.#profileCache.clear();
		return saved;
	}

	selectProfile(scope: ProfileScope, version: number | null, now: number): boolean {
		const deployed = this.#profiles.deploy(scope, version, now);
		if (deployed) this.#profileCache.clear();
		return deployed;
	}

	proposeJavaContext(
		projectId: string, baseVersion: number | null, trainingIds: string[], experiment: ContextExperiment, passed: boolean, now: number,
	): ProfileRecord | undefined {
		const scope: ProfileScope = { kind: "project", projectId };
		const active = this.active(scope);
		if ((active?.profile.version ?? null) !== baseVersion) return undefined;
		return this.#profiles.createCandidate({
			scope,
			config: mergeProfileConfigs([
				...(active === null ? [] : [active.profile.config]),
				{ context: { memoryRanking: "source-first" } },
			]),
			parentVersions: active === null ? [] : [referenceOf(active.profile)],
			baseVersion, trainingIds, heldOutIds: experiment.tasks.map(({ id }) => id),
			evaluation: { passed, scores: [], contextExperiment: experiment }, createdAt: now,
		});
	}

	approveJavaContext(projectId: string, version: number, now: number): boolean {
		const scope: ProfileScope = { kind: "project", projectId };
		const candidate = this.#profiles.get(scope, version);
		const activeVersion = this.active(scope)?.profile.version ?? null;
		if (candidate?.candidate.evaluation.contextExperiment === undefined) return false;
		if (candidate.candidate.status === "approved" && activeVersion === version) return true;
		const approved = candidate.candidate.status === "proposed" && candidate.candidate.baseVersion === activeVersion &&
			this.#profiles.approve(scope, version, now);
		if (approved) this.#profileCache.clear();
		return approved;
	}

	rollbackJavaContext(projectId: string, version: number | null, now: number): boolean {
		const scope: ProfileScope = { kind: "project", projectId };
		if (version !== null && this.#profiles.get(scope, version)?.candidate.evaluation.contextExperiment === undefined) return false;
		const deployed = this.#profiles.deploy(scope, version, now);
		if (deployed) this.#profileCache.clear();
		return deployed;
	}

	proposePolicy(
		projectId: string, taskKind: ResearchTaskKind, baseline: HarnessProfileSnapshot, changes: HarnessProfileConfig,
		trainingIds: string[], experiment: PolicyExperiment, passed: boolean, now: number,
	): ProfileRecord | undefined {
		const scope: ProfileScope = { kind: "project-task", projectId, taskKind };
		if (!this.#matchesPolicyBase(projectId, taskKind, baseline.profileVersions)) return undefined;
		const active = this.active(scope);
		return this.#profiles.createCandidate({
			scope, baseVersion: active?.profile.version ?? null,
			config: mergeProfileConfigs([active?.profile.config ?? {}, changes]), parentVersions: baseline.profileVersions,
			trainingIds, heldOutIds: experiment.tasks.map(({ id }) => id),
			evaluation: { passed, scores: [], policyExperiment: experiment }, createdAt: now,
		});
	}

	approvePolicy(projectId: string, taskKind: ResearchTaskKind, version: number, now: number): boolean {
		const scope: ProfileScope = { kind: "project-task", projectId, taskKind };
		const candidate = this.#profiles.get(scope, version);
		const approved = candidate?.candidate.status === "proposed" && candidate.candidate.evaluation.policyExperiment !== undefined &&
			this.#matchesPolicyBase(projectId, taskKind, candidate.profile.parentVersions) && this.#profiles.approve(scope, version, now);
		if (approved) this.#profileCache.clear();
		return approved;
	}

	#matchesPolicyBase(projectId: string, taskKind: ResearchTaskKind, expected: ProfileReference[]): boolean {
		const actual = this.resolve(taskKind, null, projectId, Date.now()).profileVersions;
		return actual.length === expected.length && actual.every(({ profileId, version }, index) =>
			profileId === expected[index]?.profileId && version === expected[index]?.version);
	}

	resolve(
		taskKind: string,
		explicitPreferences: JavaResearchPreferences | null,
		projectId: string | undefined,
		now: number,
	): HarnessProfileSnapshot {
		const cacheKey = profileCacheKey(taskKind, explicitPreferences, projectId);
		const cached = this.#profileCache.get(cacheKey, now);
		if (cached !== undefined) return cached;
		const global = this.#profiles.active({ kind: "global" });
		const user = this.#profiles.active({ kind: "user", userId: OWNER_PROFILE_ID });
		const task = this.#profiles.active({ kind: "task", taskKind });
		const project = projectId === undefined ? null : this.#profiles.active({ kind: "project", projectId });
		const projectTask = projectId !== undefined
			? this.#profiles.active({ kind: "project-task", projectId, taskKind }) : null;
		const records = [global, user, task, project, projectTask].filter((record): record is ProfileRecord => record !== null);
		const configs = records.map(({ profile }) => profile.config);
		if (explicitPreferences !== null) configs.push(configForJavaResearch(explicitPreferences));
		const profileVersions: ProfileReference[] = records.map(({ profile }) => ({
			profileId: profile.profileId,
			version: profile.version,
			scope: profile.scope,
		}));
		const snapshot: HarnessProfileSnapshot = {
			taskKind,
			...(projectId === undefined ? {} : { projectId }),
			profileVersions,
			config: mergeProfileConfigs(configs),
			capturedAt: now,
		};
		this.#profileCache.set(cacheKey, snapshot, now);
		return snapshot;
	}

	evolve(now: number): EvolutionResult {
		const sample = this.#trajectories.researchLabels(TRAINING_RUNS + HELD_OUT_RUNS);
		if (sample.length < TRAINING_RUNS + HELD_OUT_RUNS) {
			return { kind: "insufficient_feedback", available: sample.length };
		}
		const heldOut = sample.slice(0, HELD_OUT_RUNS);
		const training = sample.slice(HELD_OUT_RUNS);
		const active = this.active();
		const baseline = active === null ? BASELINE : javaResearchFromConfig(active.profile.config);
		const preferences = learn(baseline, training.map((trace) => trace.feedback));
		if (RESEARCH_KEYS.every((key) => preferences[key] === baseline[key])) return { kind: "unchanged" };
		const evaluation = evaluatePreferences(baseline, preferences, heldOut.map((trace) => trace.feedback));
		const candidate = this.#profiles.createCandidate({
			scope: JAVA_RESEARCH_SCOPE,
			config: mergeProfileConfigs([
				...(active === null ? [] : [active.profile.config]),
				configForJavaResearch(preferences),
			]),
			parentVersions: active === null ? [] : [referenceOf(active.profile)],
			baseVersion: active?.profile.version ?? null,
			trainingIds: training.map((trace) => trace.id),
			heldOutIds: heldOut.map((trace) => trace.id),
			evaluation,
			createdAt: now,
		});
		return { kind: evaluation.passed ? "proposed" : "rejected", candidate };
	}

	approve(version: number, now: number): boolean {
		const approved = this.#profiles.approve(JAVA_RESEARCH_SCOPE, version, now);
		if (approved) {
			this.#syncLegacySelection(version);
			this.#profileCache.clear();
		}
		return approved;
	}

	activate(version: number | null, now: number): boolean {
		const deployed = this.#profiles.deploy(JAVA_RESEARCH_SCOPE, version, now);
		if (deployed) {
			this.#syncLegacySelection(version);
			this.#profileCache.clear();
		}
		return deployed;
	}

	close(): void {
		this.#db.close();
	}

	#migrateLegacyProfiles(): void {
		const rows = this.#db.prepare("SELECT * FROM profiles ORDER BY version").all() as LegacyProfileRow[];
		for (const row of rows) {
			const proposal = JSON.parse(row.proposal) as LegacyProposal;
			const profile: HarnessProfileVersion = {
				profileId: "task:java-research",
				version: row.version,
				schemaVersion: 1,
				scope: JAVA_RESEARCH_SCOPE,
				parentVersions: proposal.baseVersion === null
					? []
					: [{ profileId: "task:java-research", version: proposal.baseVersion, scope: JAVA_RESEARCH_SCOPE }],
				config: configForJavaResearch(proposal.profile),
				provenance: {
					source: "evolution",
					trajectoryIds: [...proposal.trainingIds, ...proposal.heldOutIds],
				},
				createdAt: row.created_at,
			};
			this.#profiles.importLegacy({
				profile,
				candidate: {
					status: proposal.evaluation.passed ? "approved" : "rejected",
					baseVersion: proposal.baseVersion,
					trainingIds: proposal.trainingIds,
					heldOutIds: proposal.heldOutIds,
					evaluation: proposal.evaluation,
				},
			});
		}
		const selected = this.#db.prepare("SELECT version FROM profile_selection WHERE id = 1")
			.get() as LegacySelectionRow | undefined;
		if (selected?.version !== null && selected?.version !== undefined) {
			this.#profiles.importLegacyDeployment(JAVA_RESEARCH_SCOPE, selected.version, Date.now());
		}
	}

	#syncLegacySelection(version: number | null): void {
		this.#db.prepare("UPDATE profile_selection SET version = ? WHERE id = 1").run(version);
	}
}

function profileCacheKey(
	taskKind: string, explicitPreferences: JavaResearchPreferences | null, projectId: string | undefined,
): string {
	const preferenceValues = explicitPreferences === null
		? ["none"]
		: [
			String(explicitPreferences.architectureFirst), String(explicitPreferences.traceCalls),
			String(explicitPreferences.conciseCode), String(explicitPreferences.interviewSummary),
		];
	const values = [OWNER_PROFILE_ID, taskKind, projectId === undefined ? "project:none" : `project:some:${projectId}`, ...preferenceValues];
	return values.map((value) => `${value.length}:${value}`).join("");
}

function referenceOf(profile: HarnessProfileVersion): ProfileReference {
	return { profileId: profile.profileId, version: profile.version, scope: profile.scope };
}

function learn(baseline: JavaResearchPreferences, training: readonly ResearchFeedback[]): JavaResearchPreferences {
	const profile = { ...baseline };
	for (const key of RESEARCH_KEYS) {
		const labels = training.flatMap((feedback) => (feedback[key] === undefined ? [] : [feedback[key]]));
		if (labels.length < 5) continue;
		const support = labels.filter((label) => label).length / labels.length;
		if (support >= 0.75) profile[key] = true;
		else if (support <= 0.25) profile[key] = false;
	}
	return profile;
}
