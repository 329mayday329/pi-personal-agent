// Validates independent Validation scenarios for controlled Profile retrieval routing.

import { createHash } from "node:crypto";
import { routeMemoryRetrieval, type RetrievalRoute } from "./retrieval-router.ts";

export type ProfileRoutingAddendumScenario = {
	scenarioId: string;
	personaId: string;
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
	routerBaseline: RetrievalRoute;
	r1Policy: "benchmark_profile_only_l1";
	configurationVersion: string;
};

export type ProfileRoutingLegacyDisposition = {
	scenarioId: string;
	mainAnalysis: string;
	correction: string;
};

export type ProfileRoutingAddendum = {
	artifactId: string;
	version: "1.0.0";
	baseSuiteId: string;
	baseSuiteVersion: string;
	reviewStatus: "pending_human_review";
	legacyScenarioDispositions: readonly ProfileRoutingLegacyDisposition[];
	scenarios: readonly ProfileRoutingAddendumScenario[];
};

export type ProfileRoutingPairAssessment = {
	scenarioId: string;
	personaId: string;
	profileMemoryId: string;
	r0Route: RetrievalRoute;
	r1Route: RetrievalRoute;
	treatmentChanged: boolean;
};

export type ProfileRoutingAddendumValidation =
	| { kind: "valid"; addendum: ProfileRoutingAddendum; pairs: readonly ProfileRoutingPairAssessment[] }
	| { kind: "invalid"; issues: readonly string[] };

/** Identifies the shared benchmark-only Profile L1 treatment and its exact route override. */
export const PROFILE_ROUTING_ADAPTER = {
	version: "profile-routing-adapter-v1",
	configurationManifest: [
		"treatment=benchmark-profile-only-l1",
		"eligibleOnly=true",
		"baselineLevel=L0",
		"level=L1",
		"reason=profile_reference",
		"scope=task",
		"candidateLimit=20",
		"mmrLambda=1",
		"memoryKind=profile",
	].join("\n"),
	implementationFile: "apps/personal-agent/src/synthetic-user-profile-routing-addendum.ts",
	routeOverride: {
		level: "L1",
		reason: "profile_reference",
		scope: "task",
		candidateLimit: 20,
		mmrLambda: 1,
		memoryKind: "profile",
	},
} as const;

/** Stores the SHA-256 fingerprint of the shared Profile routing manifest. */
export const PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH = createHash("sha256")
	.update(PROFILE_ROUTING_ADAPTER.configurationManifest, "utf8")
	.digest("hex");

export type ProfileRoutingAddendumDraftV11Scenario = {
	scenarioId: string;
	personaId: string;
	runtimeProjectId: string;
	taskFamilyId: string;
	split: "validation";
	goldProfile: ProfileRoutingAddendumScenario["goldProfile"];
	task: ProfileRoutingAddendumScenario["task"];
	profileUseRationale: string;
	expectedProfileApplication: string;
	forbiddenTaskTerms: readonly [string, ...string[]];
	eligibleForProfileRouting: true;
	expectedRouterBaseline: RetrievalRoute;
	baselineInterpretation: "expected_pre_run";
	r1Policy: "benchmark_profile_only_l1";
	configurationVersion: string;
};

export type ProfileRoutingAddendumDraftV11 = {
	artifactId: "synthetic-user-profile-routing-addendum";
	version: "1.1.0";
	baseSuiteId: "personal-agent-synthetic-user";
	baseSuiteVersion: "1.0.0";
	reviewStatus: "pending_human_review";
	noTestGoldLoaded: true;
	sourceArtifacts: readonly { file: string; sha256: string }[];
	scopeMapping: {
		personaField: "personaId";
		runtimeScopeKind: "project";
		runtimeProjectField: "runtimeProjectId";
		sharedGlobalScope: false;
		isolatedPerPersona: true;
	};
	legacyScenarioDispositions: readonly ProfileRoutingLegacyDisposition[];
	scenarios: readonly ProfileRoutingAddendumDraftV11Scenario[];
};

export type ProfileRoutingAddendumDraftV11Validation =
	| { kind: "valid"; addendum: ProfileRoutingAddendumDraftV11 }
	| { kind: "invalid"; issues: readonly string[] };

const REQUIRED_LEGACY_SCENARIOS = [
	"scenario-004", "scenario-009", "scenario-014", "scenario-019", "scenario-024",
	"scenario-029", "scenario-034", "scenario-039", "scenario-044",
] as const;

/** Validates the Addendum against independent identities, evidence, task constraints, and production routes. */
export function validateProfileRoutingAddendum(value: unknown): ProfileRoutingAddendumValidation {
	const issues: string[] = [];
	const root = recordOf(value);
	if (root === undefined) return { kind: "invalid", issues: ["addendum_object_required"] };
	if (root.artifactId !== "synthetic-user-profile-routing-addendum" || root.version !== "1.0.0" ||
		root.baseSuiteId !== "personal-agent-synthetic-user" || root.baseSuiteVersion !== "1.0.0" ||
		root.reviewStatus !== "pending_human_review") issues.push("addendum_identity_invalid");
	const scenarios = scenariosOf(root.scenarios, issues);
	const dispositions = dispositionsOf(root.legacyScenarioDispositions, issues);
	if (scenarios === undefined || dispositions === undefined) return { kind: "invalid", issues };
	if (scenarios.length < 8 || scenarios.length > 10) issues.push("profile_scenario_count_invalid:" + scenarios.length);
	validateUniqueIds(scenarios, issues);
	validateLegacyDispositions(dispositions, issues);
	const pairs = scenarios.map((scenario) => assessPair(scenario, issues));
	if (issues.length > 0) return { kind: "invalid", issues };
	return {
		kind: "valid",
		addendum: {
			artifactId: root.artifactId as string,
			version: "1.0.0",
			baseSuiteId: root.baseSuiteId as string,
			baseSuiteVersion: root.baseSuiteVersion as string,
			reviewStatus: "pending_human_review",
			legacyScenarioDispositions: dispositions,
			scenarios,
		},
		pairs,
	};
}

/** Validates the reviewed v1.1 draft without changing the active v1.0 runner input. */
export function validateProfileRoutingAddendumDraftV11(value: unknown): ProfileRoutingAddendumDraftV11Validation {
	const issues: string[] = [];
	const root = recordOf(value);
	if (root === undefined) return { kind: "invalid", issues: ["addendum_draft_object_required"] };
	if (root.artifactId !== "synthetic-user-profile-routing-addendum" || root.version !== "1.1.0" ||
		root.baseSuiteId !== "personal-agent-synthetic-user" || root.baseSuiteVersion !== "1.0.0" ||
		root.reviewStatus !== "pending_human_review" || root.noTestGoldLoaded !== true ||
		!onlyKeys(root, ["artifactId", "version", "baseSuiteId", "baseSuiteVersion", "reviewStatus", "noTestGoldLoaded",
			"sourceArtifacts", "scopeMapping", "legacyScenarioDispositions", "scenarios"])) {
		issues.push("addendum_draft_identity_invalid");
	}
	const scopeMapping = recordOf(root.scopeMapping);
	if (scopeMapping === undefined || scopeMapping.personaField !== "personaId" ||
		scopeMapping.runtimeScopeKind !== "project" || scopeMapping.runtimeProjectField !== "runtimeProjectId" ||
		scopeMapping.sharedGlobalScope !== false || scopeMapping.isolatedPerPersona !== true ||
		!onlyKeys(scopeMapping, ["personaField", "runtimeScopeKind", "runtimeProjectField", "sharedGlobalScope", "isolatedPerPersona"])) {
		issues.push("addendum_draft_scope_mapping_invalid");
	}
	const sourceArtifacts = sourceArtifactsOf(root.sourceArtifacts, issues);
	const scenarios = draftScenariosOf(root.scenarios, issues);
	const dispositions = dispositionsOf(root.legacyScenarioDispositions, issues);
	if (sourceArtifacts === undefined || scenarios === undefined || dispositions === undefined) {
		return { kind: "invalid", issues };
	}
	if (scenarios.length !== 8) issues.push("addendum_draft_scenario_count_invalid:" + scenarios.length);
	validateUniqueDraftIds(scenarios, issues);
	validateLegacyDispositions(dispositions, issues);
	if (issues.length > 0) return { kind: "invalid", issues };
	return {
		kind: "valid",
		addendum: {
			artifactId: "synthetic-user-profile-routing-addendum",
			version: "1.1.0",
			baseSuiteId: "personal-agent-synthetic-user",
			baseSuiteVersion: "1.0.0",
			reviewStatus: "pending_human_review",
			noTestGoldLoaded: true,
			sourceArtifacts,
			scopeMapping: {
				personaField: "personaId",
				runtimeScopeKind: "project",
				runtimeProjectField: "runtimeProjectId",
				sharedGlobalScope: false,
				isolatedPerPersona: true,
			},
			legacyScenarioDispositions: dispositions,
			scenarios,
		},
	};
}

/** Applies the benchmark-only Profile L1 override to an eligible scenario routed to L0. */
export function applyProfileRoutingTreatment(
	route: RetrievalRoute,
	scenario: ProfileRoutingAddendumScenario,
): RetrievalRoute {
	return applyBenchmarkProfileOnlyL1(route, scenario.eligibleForProfileRouting);
}

/** Applies the benchmark-only L1 override without changing the production Router. */
export function applyBenchmarkProfileOnlyL1(route: RetrievalRoute, eligible: boolean): RetrievalRoute {
	if (!eligible || route.level !== "L0") return route;
	return { ...PROFILE_ROUTING_ADAPTER.routeOverride };
}

/** Parses the synthetic Addendum scenario records and enforces the Validation-only contract. */
function scenariosOf(value: unknown, issues: string[]): ProfileRoutingAddendumScenario[] | undefined {
	if (!Array.isArray(value)) {
		issues.push("addendum_scenarios_array_required");
		return undefined;
	}
	const scenarios: ProfileRoutingAddendumScenario[] = [];
	for (const [index, raw] of value.entries()) {
		const scenario = scenarioOf(raw);
		if (scenario === undefined) issues.push("addendum_scenario_invalid:" + index);
		else scenarios.push(scenario);
	}
	return scenarios.length === value.length ? scenarios : undefined;
}

function draftScenariosOf(value: unknown, issues: string[]): ProfileRoutingAddendumDraftV11Scenario[] | undefined {
	if (!Array.isArray(value)) {
		issues.push("addendum_draft_scenarios_array_required");
		return undefined;
	}
	const scenarios: ProfileRoutingAddendumDraftV11Scenario[] = [];
	for (const [index, raw] of value.entries()) {
		const scenario = draftScenarioOf(raw);
		if (scenario === undefined) issues.push("addendum_draft_scenario_invalid:" + index);
		else scenarios.push(scenario);
	}
	return scenarios.length === value.length ? scenarios : undefined;
}

function draftScenarioOf(value: unknown): ProfileRoutingAddendumDraftV11Scenario | undefined {
	const scenario = recordOf(value);
	const profile = scenario === undefined ? undefined : recordOf(scenario.goldProfile);
	const task = scenario === undefined ? undefined : recordOf(scenario.task);
	if (scenario === undefined || profile === undefined || task === undefined ||
		!nonEmptyText(scenario.scenarioId) || !nonEmptyText(scenario.personaId) ||
		scenario.runtimeProjectId !== "synthetic-" + scenario.personaId ||
		!nonEmptyText(scenario.taskFamilyId) || scenario.split !== "validation" ||
		!nonEmptyText(profile.memoryId) || !nonEmptyText(profile.underlyingFactId) ||
		!nonEmptyText(profile.canonicalClaim) || !nonEmptyText(profile.sourceText) ||
		!nonEmptyText(profile.sourceQuote) || !nonEmptyText(profile.evidenceRef) ||
		!nonEmptyText(task.evaluationId) || !nonEmptyText(task.message) || task.taskKind !== "conversation" ||
		task.requiresExternalSource !== false || task.requiresFileAccess !== false || task.requiresTools !== false ||
		!nonEmptyStringArray(scenario.forbiddenTaskTerms) || !nonEmptyText(scenario.profileUseRationale) ||
		!nonEmptyText(scenario.expectedProfileApplication) || scenario.eligibleForProfileRouting !== true ||
		!validRoute(scenario.expectedRouterBaseline) || scenario.baselineInterpretation !== "expected_pre_run" ||
		scenario.r1Policy !== "benchmark_profile_only_l1" || !nonEmptyText(scenario.configurationVersion) ||
		!onlyKeys(scenario, ["scenarioId", "personaId", "runtimeProjectId", "taskFamilyId", "split", "goldProfile", "task",
			"forbiddenTaskTerms", "profileUseRationale", "expectedProfileApplication", "eligibleForProfileRouting",
			"expectedRouterBaseline", "baselineInterpretation", "r1Policy", "configurationVersion"]) ||
		!onlyKeys(profile, ["memoryId", "underlyingFactId", "canonicalClaim", "sourceText", "sourceQuote", "evidenceRef"]) ||
		!onlyKeys(task, ["evaluationId", "message", "taskKind", "requiresExternalSource", "requiresFileAccess", "requiresTools"])) {
		return undefined;
	}
	const taskMessage = task.message as string;
	const taskTerms = scenario.forbiddenTaskTerms as string[];
	if (!(profile.sourceText as string).includes(profile.sourceQuote as string) ||
		taskTerms.some((term) => taskMessage.normalize("NFKC").toLowerCase().includes(term.normalize("NFKC").toLowerCase()))) {
		return undefined;
	}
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
			sourceText: profile.sourceText as string,
			sourceQuote: profile.sourceQuote as string,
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
		expectedRouterBaseline: scenario.expectedRouterBaseline as RetrievalRoute,
		baselineInterpretation: "expected_pre_run",
		r1Policy: "benchmark_profile_only_l1",
		configurationVersion: scenario.configurationVersion as string,
	};
}

function sourceArtifactsOf(value: unknown, issues: string[]): { file: string; sha256: string }[] | undefined {
	if (!Array.isArray(value) || value.length !== 2) {
		issues.push("addendum_draft_source_artifacts_invalid");
		return undefined;
	}
	const artifacts: { file: string; sha256: string }[] = [];
	for (const [index, raw] of value.entries()) {
		const artifact = recordOf(raw);
		if (artifact === undefined || !nonEmptyText(artifact.file) || typeof artifact.sha256 !== "string" ||
			!/^[a-f0-9]{64}$/.test(artifact.sha256) || !onlyKeys(artifact, ["file", "sha256"])) {
			issues.push("addendum_draft_source_artifact_invalid:" + index);
			continue;
		}
		artifacts.push({ file: artifact.file as string, sha256: artifact.sha256 });
	}
	return artifacts.length === value.length ? artifacts : undefined;
}

function validateUniqueDraftIds(scenarios: readonly ProfileRoutingAddendumDraftV11Scenario[], issues: string[]): void {
	const idSets = [
		["scenarioId", scenarios.map(({ scenarioId }) => scenarioId)],
		["personaId", scenarios.map(({ personaId }) => personaId)],
		["runtimeProjectId", scenarios.map(({ runtimeProjectId }) => runtimeProjectId)],
		["taskFamilyId", scenarios.map(({ taskFamilyId }) => taskFamilyId)],
		["memoryId", scenarios.map(({ goldProfile }) => goldProfile.memoryId)],
		["underlyingFactId", scenarios.map(({ goldProfile }) => goldProfile.underlyingFactId)],
		["evaluationId", scenarios.map(({ task }) => task.evaluationId)],
	] as const;
	for (const [field, values] of idSets) {
		if (new Set(values).size !== values.length) issues.push("addendum_draft_" + field + "_duplicate");
	}
}

function scenarioOf(value: unknown): ProfileRoutingAddendumScenario | undefined {
	const scenario = recordOf(value);
	const profile = scenario === undefined ? undefined : recordOf(scenario.goldProfile);
	const task = scenario === undefined ? undefined : recordOf(scenario.task);
	if (scenario === undefined || profile === undefined || task === undefined ||
		!nonEmptyText(scenario.scenarioId) || !nonEmptyText(scenario.personaId) || !nonEmptyText(scenario.taskFamilyId) ||
		scenario.split !== "validation" || !nonEmptyText(profile.memoryId) || !nonEmptyText(profile.underlyingFactId) ||
		!nonEmptyText(profile.canonicalClaim) || !nonEmptyText(profile.sourceText) || !nonEmptyText(profile.sourceQuote) ||
		!nonEmptyText(profile.evidenceRef) || !nonEmptyText(task.evaluationId) || !nonEmptyText(task.message) ||
		task.taskKind !== "conversation" || task.requiresExternalSource !== false || task.requiresFileAccess !== false ||
		task.requiresTools !== false || !nonEmptyStringArray(scenario.forbiddenTaskTerms) ||
		!nonEmptyText(scenario.profileUseRationale) || !nonEmptyText(scenario.expectedProfileApplication) ||
		scenario.eligibleForProfileRouting !== true || scenario.r1Policy !== "benchmark_profile_only_l1" ||
		!nonEmptyText(scenario.configurationVersion) || !validRoute(scenario.routerBaseline) ||
		!onlyKeys(scenario, ["scenarioId", "personaId", "taskFamilyId", "split", "goldProfile", "task", "forbiddenTaskTerms",
			"profileUseRationale", "expectedProfileApplication", "eligibleForProfileRouting", "routerBaseline", "r1Policy", "configurationVersion"]) ||
		!onlyKeys(profile, ["memoryId", "underlyingFactId", "canonicalClaim", "sourceText", "sourceQuote", "evidenceRef"]) ||
		!onlyKeys(task, ["evaluationId", "message", "taskKind", "requiresExternalSource", "requiresFileAccess", "requiresTools"])) return undefined;
	const taskMessage = task.message as string;
	const taskTerms = scenario.forbiddenTaskTerms as string[];
	if (!(profile.sourceText as string).includes(profile.sourceQuote as string) ||
		taskTerms.some((term) => taskMessage.normalize("NFKC").toLowerCase().includes(term.normalize("NFKC").toLowerCase()))) {
		return undefined;
	}
	return {
		scenarioId: scenario.scenarioId as string,
		personaId: scenario.personaId as string,
		taskFamilyId: scenario.taskFamilyId as string,
		split: "validation",
		goldProfile: {
			memoryId: profile.memoryId as string,
			underlyingFactId: profile.underlyingFactId as string,
			canonicalClaim: profile.canonicalClaim as string,
			sourceText: profile.sourceText as string,
			sourceQuote: profile.sourceQuote as string,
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
		forbiddenTaskTerms: taskTerms as [string, ...string[]],
		profileUseRationale: scenario.profileUseRationale as string,
		expectedProfileApplication: scenario.expectedProfileApplication as string,
		eligibleForProfileRouting: true,
		routerBaseline: scenario.routerBaseline as RetrievalRoute,
		r1Policy: "benchmark_profile_only_l1",
		configurationVersion: scenario.configurationVersion as string,
	};
}

function dispositionsOf(value: unknown, issues: string[]): ProfileRoutingLegacyDisposition[] | undefined {
	if (!Array.isArray(value)) {
		issues.push("legacy_dispositions_array_required");
		return undefined;
	}
	const dispositions: ProfileRoutingLegacyDisposition[] = [];
	for (const [index, raw] of value.entries()) {
		const disposition = recordOf(raw);
		if (disposition === undefined || !nonEmptyText(disposition.scenarioId) || !nonEmptyText(disposition.mainAnalysis) ||
			!nonEmptyText(disposition.correction) || !onlyKeys(disposition, ["scenarioId", "mainAnalysis", "correction"])) {
			issues.push("legacy_disposition_invalid:" + index);
			continue;
		}
		dispositions.push({
			scenarioId: disposition.scenarioId as string,
			mainAnalysis: disposition.mainAnalysis as string,
			correction: disposition.correction as string,
		});
	}
	return dispositions.length === value.length ? dispositions : undefined;
}

function validateUniqueIds(scenarios: readonly ProfileRoutingAddendumScenario[], issues: string[]): void {
	const idSets = [
		["scenarioId", scenarios.map(({ scenarioId }) => scenarioId)],
		["personaId", scenarios.map(({ personaId }) => personaId)],
		["taskFamilyId", scenarios.map(({ taskFamilyId }) => taskFamilyId)],
		["memoryId", scenarios.map(({ goldProfile }) => goldProfile.memoryId)],
		["underlyingFactId", scenarios.map(({ goldProfile }) => goldProfile.underlyingFactId)],
		["evidenceRef", scenarios.map(({ goldProfile }) => goldProfile.evidenceRef)],
		["evaluationId", scenarios.map(({ task }) => task.evaluationId)],
	] as const;
	for (const [field, values] of idSets) {
		if (new Set(values).size !== values.length) issues.push("addendum_" + field + "_duplicate");
	}
}

function validateLegacyDispositions(dispositions: readonly ProfileRoutingLegacyDisposition[], issues: string[]): void {
	const actual = new Set(dispositions.map(({ scenarioId }) => scenarioId));
	if (actual.size !== dispositions.length || actual.size !== REQUIRED_LEGACY_SCENARIOS.length ||
		REQUIRED_LEGACY_SCENARIOS.some((scenarioId) => !actual.has(scenarioId))) issues.push("legacy_disposition_coverage_invalid");
}

function assessPair(scenario: ProfileRoutingAddendumScenario, issues: string[]): ProfileRoutingPairAssessment {
	const r0Route = routeMemoryRetrieval(scenario.task.taskKind, scenario.task.message, scenario.personaId);
	if (!sameRoute(r0Route, scenario.routerBaseline)) issues.push("router_baseline_mismatch:" + scenario.scenarioId);
	const r1Route = applyProfileRoutingTreatment(r0Route, scenario);
	return {
		scenarioId: scenario.scenarioId,
		personaId: scenario.personaId,
		profileMemoryId: scenario.goldProfile.memoryId,
		r0Route,
		r1Route,
		treatmentChanged: r0Route.level === "L0" && r1Route.level === "L1",
	};
}

function sameRoute(left: RetrievalRoute, right: RetrievalRoute): boolean {
	return left.level === right.level && left.reason === right.reason && left.scope === right.scope &&
		left.candidateLimit === right.candidateLimit && left.mmrLambda === right.mmrLambda && left.memoryKind === right.memoryKind;
}

function validRoute(value: unknown): value is RetrievalRoute {
	const route = recordOf(value);
	return route !== undefined && ["L0", "L1", "L2", "L3"].includes(String(route.level)) &&
		["unnecessary", "profile_reference", "task_default", "historical_reference", "cross_project_reference", "daily_interest"].includes(String(route.reason)) &&
		["task", "project", "all"].includes(String(route.scope)) && Number.isSafeInteger(route.candidateLimit) &&
		typeof route.candidateLimit === "number" && route.candidateLimit >= 0 &&
		typeof route.mmrLambda === "number" && Number.isFinite(route.mmrLambda) &&
		(route.memoryKind === undefined || route.memoryKind === "profile");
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
