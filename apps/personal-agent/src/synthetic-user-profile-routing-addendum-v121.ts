// Validates the v1.2.1 Benchmark Addendum without changing the hashed routing Adapter source.

import { PROFILE_ROUTING_ADAPTER, PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH } from "./synthetic-user-profile-routing-addendum.ts";
import { routeMemoryRetrieval, type RetrievalRoute } from "./retrieval-router.ts";

export type ProfileRoutingAddendumDraftV121Scenario = {
	scenarioId: string;
	personaId: string;
	runtimeProjectId: string;
	taskFamilyId: string;
	split: "validation";
	goldProfile: {
		memoryId: string;
		underlyingFactId: string;
		canonicalClaim: string;
		sourceText: string;
		sourceQuote: string;
		evidenceRef: string;
	};
	task: {
		evaluationId: string;
		message: string;
		taskKind: "conversation";
		requiresExternalSource: false;
		requiresFileAccess: false;
		requiresTools: false;
	};
	profileUseRationale: string;
	expectedProfileApplication: string;
	forbiddenTaskTerms: readonly [string, ...string[]];
	eligibleForProfileRouting: true;
	expectedRouterBaseline: RetrievalRoute;
	baselineInterpretation: "expected_pre_run";
	r1Policy: "benchmark_profile_only_l1";
	configurationVersion: string;
	profileDataPath: "seeded_gold_fixture";
	captureInputStatus: "not_provided_not_run";
	baselineDistinctiveness: "common_default" | "moderately_distinctive" | "highly_distinctive";
	baselineSatisfactionStatus: "not_yet_measured";
	configurationHash: string;
};

export type ProfileRoutingAddendumDraftV121 = {
	artifactId: "synthetic-user-profile-routing-addendum";
	version: "1.2.1";
	baseSuiteId: "personal-agent-synthetic-user";
	baseSuiteVersion: "1.0.0";
	reviewStatus: "pending_human_review" | "reviewed" | "approved";
	noTestGoldLoaded: true;
	scenarios: readonly ProfileRoutingAddendumDraftV121Scenario[];
};

export type ProfileRoutingAddendumDraftV121Validation =
	| { kind: "valid"; addendum: ProfileRoutingAddendumDraftV121 }
	| { kind: "invalid"; issues: readonly string[] };

const REQUIRED_LEGACY_SCENARIOS = [
	"scenario-004", "scenario-009", "scenario-014", "scenario-019", "scenario-024",
	"scenario-029", "scenario-034", "scenario-039", "scenario-044",
] as const;

/** Validates the v1.2.1 Draft Addendum and enforces unique Persona-to-Project mappings. */
export function validateProfileRoutingAddendumDraftV121(value: unknown): ProfileRoutingAddendumDraftV121Validation {
	const issues: string[] = [];
	const root = recordOf(value);
	if (root === undefined) return { kind: "invalid", issues: ["addendum_v121_object_required"] };
	if (root.artifactId !== "synthetic-user-profile-routing-addendum" || root.version !== "1.2.1" ||
		root.baseSuiteId !== "personal-agent-synthetic-user" || root.baseSuiteVersion !== "1.0.0" ||
		root.noTestGoldLoaded !== true || !["pending_human_review", "reviewed", "approved"].includes(String(root.reviewStatus))) {
		issues.push("addendum_v121_identity_invalid");
	}
	const scopeMapping = recordOf(root.scopeMapping);
	if (scopeMapping === undefined || scopeMapping.personaField !== "personaId" ||
		scopeMapping.runtimeScopeKind !== "project" || scopeMapping.runtimeProjectField !== "runtimeProjectId" ||
		scopeMapping.sharedGlobalScope !== false || scopeMapping.isolatedPerPersona !== true) {
		issues.push("addendum_v121_scope_mapping_invalid");
	}
	if (!validSourceArtifacts(root.sourceArtifacts)) issues.push("addendum_v121_source_artifacts_invalid");
	const scenarios = scenariosOf(root.scenarios, issues);
	const dispositions = dispositionsOf(root.legacyScenarioDispositions);
	if (dispositions === undefined) issues.push("addendum_v121_legacy_dispositions_invalid");
	if (scenarios === undefined) return { kind: "invalid", issues };
	if (scenarios.length !== 12) issues.push("addendum_v121_scenario_count_invalid:" + scenarios.length);
	validateUniqueScenarioIds(scenarios, issues);
	if (dispositions !== undefined) validateLegacyDispositions(dispositions, issues);
	if (root.reviewStatus === "pending_human_review" &&
		(!Array.isArray(root.reviewRecords) || root.reviewRecords.length !== 0)) issues.push("addendum_v121_pending_review_records_invalid");
	if (issues.length > 0) return { kind: "invalid", issues };
	return {
		kind: "valid",
		addendum: {
			artifactId: "synthetic-user-profile-routing-addendum",
			version: "1.2.1",
			baseSuiteId: "personal-agent-synthetic-user",
			baseSuiteVersion: "1.0.0",
			reviewStatus: root.reviewStatus as ProfileRoutingAddendumDraftV121["reviewStatus"],
			noTestGoldLoaded: true,
			scenarios,
		},
	};
}

function scenariosOf(value: unknown, issues: string[]): ProfileRoutingAddendumDraftV121Scenario[] | undefined {
	if (!Array.isArray(value)) {
		issues.push("addendum_v121_scenarios_array_required");
		return undefined;
	}
	const scenarios: ProfileRoutingAddendumDraftV121Scenario[] = [];
	for (const [index, raw] of value.entries()) {
		const scenario = scenarioOf(raw);
		if (scenario === undefined) issues.push("addendum_v121_scenario_invalid:" + index);
		else scenarios.push(scenario);
	}
	return scenarios.length === value.length ? scenarios : undefined;
}

function scenarioOf(value: unknown): ProfileRoutingAddendumDraftV121Scenario | undefined {
	const scenario = recordOf(value);
	const profile = scenario === undefined ? undefined : recordOf(scenario.goldProfile);
	const task = scenario === undefined ? undefined : recordOf(scenario.task);
	if (scenario === undefined || profile === undefined || task === undefined ||
		!nonEmptyText(scenario.scenarioId) || !nonEmptyText(scenario.personaId) ||
		scenario.runtimeProjectId !== "synthetic-" + scenario.personaId || !nonEmptyText(scenario.taskFamilyId) ||
		scenario.split !== "validation" || !nonEmptyText(profile.memoryId) || !nonEmptyText(profile.underlyingFactId) ||
		!nonEmptyText(profile.canonicalClaim) || !nonEmptyText(profile.sourceText) || !nonEmptyText(profile.sourceQuote) ||
		!nonEmptyText(profile.evidenceRef) || profile.sourceProvenance !== "controlled_synthetic_profile_fixture" ||
		!nonEmptyText(task.evaluationId) || !nonEmptyText(task.message) || task.taskKind !== "conversation" ||
		task.requiresExternalSource !== false || task.requiresFileAccess !== false || task.requiresTools !== false ||
		!nonEmptyStringArray(scenario.forbiddenTaskTerms) || !nonEmptyText(scenario.profileUseRationale) ||
		!nonEmptyText(scenario.expectedProfileApplication) || scenario.eligibleForProfileRouting !== true ||
		!validRoute(scenario.expectedRouterBaseline) || scenario.baselineInterpretation !== "expected_pre_run" ||
		scenario.r1Policy !== "benchmark_profile_only_l1" || scenario.configurationVersion !== PROFILE_ROUTING_ADAPTER.version ||
		scenario.configurationHash !== PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH ||
		scenario.profileDataPath !== "seeded_gold_fixture" || scenario.captureInputStatus !== "not_provided_not_run" ||
		!["common_default", "moderately_distinctive", "highly_distinctive"].includes(String(scenario.baselineDistinctiveness)) ||
		scenario.baselineSatisfactionStatus !== "not_yet_measured" ||
		!onlyKeys(scenario, ["scenarioId", "personaId", "runtimeProjectId", "taskFamilyId", "split", "goldProfile", "task",
			"profileUseRationale", "expectedProfileApplication", "forbiddenTaskTerms", "eligibleForProfileRouting", "r1Policy",
			"configurationVersion", "expectedRouterBaseline", "baselineInterpretation", "profileDataPath", "captureInputStatus",
			"baselineDistinctiveness", "baselineSatisfactionStatus", "configurationHash"]) ||
		!onlyKeys(profile, ["memoryId", "underlyingFactId", "canonicalClaim", "sourceText", "sourceQuote", "evidenceRef", "sourceProvenance"]) ||
		!onlyKeys(task, ["evaluationId", "message", "taskKind", "requiresExternalSource", "requiresFileAccess", "requiresTools"])) {
		return undefined;
	}
	const taskTerms = scenario.forbiddenTaskTerms as string[];
	const taskMessage = task.message as string;
	const sourceText = profile.sourceText as string;
	const sourceQuote = profile.sourceQuote as string;
	if (!sourceText.includes(sourceQuote) ||
		taskTerms.some((term) => taskMessage.normalize("NFKC").toLowerCase().includes(term.normalize("NFKC").toLowerCase()))) {
		return undefined;
	}
	const expectedRouterBaseline = scenario.expectedRouterBaseline as RetrievalRoute;
	const actualRouterBaseline = routeMemoryRetrieval("conversation", taskMessage, scenario.runtimeProjectId as string);
	if (!sameRoute(expectedRouterBaseline, actualRouterBaseline)) return undefined;
	return {
		scenarioId: scenario.scenarioId as string,
		personaId: scenario.personaId as string,
		runtimeProjectId: scenario.runtimeProjectId as string,
		taskFamilyId: scenario.taskFamilyId as string,
		split: "validation",
		goldProfile: {
			memoryId: profile.memoryId as string,
			underlyingFactId: profile.underlyingFactId as string,
			canonicalClaim: profile.canonicalClaim as string,
			sourceText,
			sourceQuote,
			evidenceRef: profile.evidenceRef as string,
		},
		task: {
			evaluationId: task.evaluationId as string,
			message: taskMessage,
			taskKind: "conversation",
			requiresExternalSource: false,
			requiresFileAccess: false,
			requiresTools: false,
		},
		profileUseRationale: scenario.profileUseRationale as string,
		expectedProfileApplication: scenario.expectedProfileApplication as string,
		forbiddenTaskTerms: taskTerms as [string, ...string[]],
		eligibleForProfileRouting: true,
		expectedRouterBaseline,
		baselineInterpretation: "expected_pre_run",
		r1Policy: "benchmark_profile_only_l1",
		configurationVersion: PROFILE_ROUTING_ADAPTER.version,
		profileDataPath: "seeded_gold_fixture",
		captureInputStatus: "not_provided_not_run",
		baselineDistinctiveness: scenario.baselineDistinctiveness as ProfileRoutingAddendumDraftV121Scenario["baselineDistinctiveness"],
		baselineSatisfactionStatus: "not_yet_measured",
		configurationHash: PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH,
	};
}

function validSourceArtifacts(value: unknown): boolean {
	if (!Array.isArray(value) || value.length !== 2) return false;
	return value.every((raw) => {
		const artifact = recordOf(raw);
		return artifact !== undefined && nonEmptyText(artifact.file) && typeof artifact.sha256 === "string" &&
			/^[a-f0-9]{64}$/.test(artifact.sha256) && onlyKeys(artifact, ["file", "sha256"]);
	});
}

function dispositionsOf(value: unknown): { scenarioId: string; mainAnalysis: string; correction: string }[] | undefined {
	if (!Array.isArray(value) || value.length !== REQUIRED_LEGACY_SCENARIOS.length) return undefined;
	const dispositions: { scenarioId: string; mainAnalysis: string; correction: string }[] = [];
	for (const raw of value) {
		const disposition = recordOf(raw);
		if (disposition === undefined || !nonEmptyText(disposition.scenarioId) || !nonEmptyText(disposition.mainAnalysis) ||
			!nonEmptyText(disposition.correction) || !onlyKeys(disposition, ["scenarioId", "mainAnalysis", "correction"])) return undefined;
		dispositions.push({
			scenarioId: disposition.scenarioId,
			mainAnalysis: disposition.mainAnalysis,
			correction: disposition.correction,
		});
	}
	return dispositions;
}

function validateUniqueScenarioIds(scenarios: readonly ProfileRoutingAddendumDraftV121Scenario[], issues: string[]): void {
	const values = [
		["scenarioId", scenarios.map(({ scenarioId }) => scenarioId)],
		["personaId", scenarios.map(({ personaId }) => personaId)],
		["runtimeProjectId", scenarios.map(({ runtimeProjectId }) => runtimeProjectId)],
		["taskFamilyId", scenarios.map(({ taskFamilyId }) => taskFamilyId)],
		["memoryId", scenarios.map(({ goldProfile }) => goldProfile.memoryId)],
		["underlyingFactId", scenarios.map(({ goldProfile }) => goldProfile.underlyingFactId)],
		["evaluationId", scenarios.map(({ task }) => task.evaluationId)],
	] as const;
	for (const [field, ids] of values) {
		if (new Set(ids).size !== ids.length) issues.push("addendum_v121_" + field + "_duplicate");
	}
}

function validateLegacyDispositions(
	dispositions: readonly { scenarioId: string; mainAnalysis: string; correction: string }[], issues: string[],
): void {
	const actual = new Set(dispositions.map(({ scenarioId }) => scenarioId));
	if (actual.size !== REQUIRED_LEGACY_SCENARIOS.length || REQUIRED_LEGACY_SCENARIOS.some((scenarioId) => !actual.has(scenarioId))) {
		issues.push("addendum_v121_legacy_disposition_coverage_invalid");
	}
}

function validRoute(value: unknown): value is RetrievalRoute {
	const route = recordOf(value);
	return route !== undefined && ["L0", "L1", "L2", "L3"].includes(String(route.level)) &&
		["unnecessary", "profile_reference", "task_default", "historical_reference", "cross_project_reference", "daily_interest"]
			.includes(String(route.reason)) && ["task", "project", "all"].includes(String(route.scope)) &&
		Number.isSafeInteger(route.candidateLimit) && typeof route.candidateLimit === "number" && route.candidateLimit >= 0 &&
		typeof route.mmrLambda === "number" && Number.isFinite(route.mmrLambda) &&
		(route.memoryKind === undefined || route.memoryKind === "profile");
}

function sameRoute(left: RetrievalRoute, right: RetrievalRoute): boolean {
	return left.level === right.level && left.reason === right.reason && left.scope === right.scope &&
		left.candidateLimit === right.candidateLimit && left.mmrLambda === right.mmrLambda && left.memoryKind === right.memoryKind;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function nonEmptyText(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function nonEmptyStringArray(value: unknown): value is [string, ...string[]] {
	return Array.isArray(value) && value.length > 0 && value.every(nonEmptyText) && new Set(value).size === value.length;
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
	const allowedSet = new Set(allowed);
	return Object.keys(record).every((key) => allowedSet.has(key));
}
