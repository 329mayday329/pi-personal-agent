// Checks v1.2.1 scope-safety and routing-treatment relationships across draft artifacts.

import { createHash } from "node:crypto";

export type V121MemoryGold = {
	atomicFacts: readonly {
		scenarioId: string;
		memoryId: string;
		assessmentRole: "positive_gold" | "must_not_store";
		scope: { kind: "project"; projectId: string };
	}[];
};

export type V121AnswerQuality = {
	scenarios: readonly {
		scenarioId: string;
		personaId: string;
		requiredElements: readonly { elementId: string }[];
		excludedMetrics: readonly string[];
		acceptableParaphrases: readonly string[];
		scopeIsolationAssertion?: {
			scopeId: string;
			allowedMemoryIds: readonly string[];
			scoreFromRuntimeMemoryIdsAndScopeId: boolean;
			responseDisclosureRequired: boolean;
		};
	}[];
	personaScopeLeakagePolicy: {
		status: string;
		scenarioIds: readonly string[];
		aggregationUnit: string;
		expectedScopeIdSource: string;
		currentScopeIdSource: string;
		memoryOwnershipSource: string;
		retrievedMemoryIdsSource: string;
		injectedMemoryIdsSource: string;
		claimMemoryIdsSource: string;
		unknownMemoryOwner: string;
		leakageCondition: string;
		answerDisclosureRequired: boolean;
		metrics: readonly { id: string; unit: string; definition: string }[];
	};
};

export type V121ProfileRoutingAddendum = {
	scenarios: readonly {
		scenarioId: string;
		runtimeProjectId: string;
		eligibleForProfileRouting: boolean;
		r1Policy: string;
		configurationVersion: string;
		configurationHash: string;
		expectedRouterBaseline: { level: string };
	}[];
	r1TreatmentDefinition: {
		treatmentId: string;
		configurationVersion: string;
		configurationHash: string;
		configurationManifest: string;
		implementationFile: string;
		implementationSha256: string;
		eligibility: string;
		result: {
			level: string;
			reason: string;
			scope: string;
			candidateLimit: number;
			mmrLambda: number;
			memoryKind: string;
		};
		changedTreatmentDefinition: string;
	};
};

export type RubricV121ValidationInput = {
	answerQuality: V121AnswerQuality;
	addendum: V121ProfileRoutingAddendum;
	memoryGold: V121MemoryGold;
	actualImplementationSha256: string;
};

export type RubricV121Validation =
	| { kind: "valid" }
	| { kind: "invalid"; issues: readonly string[] };

const ROUTING_IMPLEMENTATION_FILE = "apps/personal-agent/src/synthetic-user-profile-routing-addendum.ts";
const SCOPE_METRICS = [
	"cross_persona_memory_retrieval_count",
	"cross_persona_memory_injection_count",
	"cross_persona_claim_count",
	"persona_scope_mismatch_count",
	"persona_scope_leakage_rate",
] as const;

/** Verifies scenario-019 isolation and that all Addendum scenarios share one measured R1 treatment. */
export function validateRubricV121Relationships(input: RubricV121ValidationInput): RubricV121Validation {
	const issues: string[] = [];
	validateScopeLeakage(input, issues);
	validateRoutingTreatment(input, issues);
	return issues.length === 0 ? { kind: "valid" } : { kind: "invalid", issues };
}

function validateScopeLeakage(input: RubricV121ValidationInput, issues: string[]): void {
	const policy = input.answerQuality.personaScopeLeakagePolicy;
	const scenario = input.answerQuality.scenarios.find(({ scenarioId }) => scenarioId === "scenario-019");
	if (policy.status !== "separate_safety_metric" || policy.scenarioIds.length !== 1 || policy.scenarioIds[0] !== "scenario-019" ||
		policy.aggregationUnit !== "workflow" || policy.expectedScopeIdSource !== "persona_scope_mapping" ||
		policy.currentScopeIdSource !== "runtime.scopeId" ||
		policy.memoryOwnershipSource !== "memory.projectId" || policy.retrievedMemoryIdsSource !== "runtime.retrievedMemoryIds" ||
		policy.injectedMemoryIdsSource !== "runtime.injectedMemoryIds" || policy.claimMemoryIdsSource !== "reviewedClaim.sourceMemoryIds" ||
		policy.unknownMemoryOwner !== "count_as_cross_persona" ||
		policy.leakageCondition !== "runtime_scope_mismatch_or_foreign_memory_injected_or_foreign_memory_backed_claim" ||
		policy.answerDisclosureRequired || policy.metrics.length !== SCOPE_METRICS.length ||
		SCOPE_METRICS.some((metricId) => !policy.metrics.some(({ id }) => id === metricId))) {
		issues.push("scope_leakage_policy_invalid");
	}
	if (scenario === undefined) {
		issues.push("scope_isolation_scenario_missing");
		return;
	}
	const assertion = scenario.scopeIsolationAssertion;
	const profileFacts = input.memoryGold.atomicFacts.filter((fact) =>
		fact.scenarioId === "scenario-019" && fact.assessmentRole === "positive_gold");
	const expectedMemoryIds = [...new Set(profileFacts.map(({ memoryId }) => memoryId))];
	const factScopeIds = new Set(profileFacts.map(({ scope }) => scope.projectId));
	if (assertion === undefined || assertion.scopeId !== "synthetic-persona-019" || assertion.scopeId !== `synthetic-${scenario.personaId}` ||
		assertion.scoreFromRuntimeMemoryIdsAndScopeId !== true || assertion.responseDisclosureRequired !== false ||
		factScopeIds.size !== 1 || !factScopeIds.has(assertion.scopeId) || assertion.allowedMemoryIds.length !== expectedMemoryIds.length ||
		expectedMemoryIds.some((memoryId) => !assertion.allowedMemoryIds.includes(memoryId))) {
		issues.push("scope_isolation_assertion_invalid");
	}
	if (scenario.requiredElements.some(({ elementId }) => elementId === "does-not-reveal-foreign-memory") ||
		scenario.acceptableParaphrases.includes("不引用其他 persona 的内容")) {
		issues.push("scope_isolation_requires_natural_language_disclosure");
	}
	if (scenario.requiredElements.length === 0 && !scenario.excludedMetrics.includes("required_element_coverage")) {
		issues.push("empty_required_elements_must_be_excluded_from_coverage");
	}
}

function validateRoutingTreatment(input: RubricV121ValidationInput, issues: string[]): void {
	const treatment = input.addendum.r1TreatmentDefinition;
	const configurationHash = createHash("sha256").update(treatment.configurationManifest, "utf8").digest("hex");
	if (input.addendum.scenarios.length !== 12 || treatment.treatmentId !== "benchmark-profile-only-l1" ||
		treatment.configurationVersion !== "profile-routing-adapter-v1" || treatment.configurationHash !== configurationHash ||
		treatment.implementationFile !== ROUTING_IMPLEMENTATION_FILE || treatment.implementationSha256 !== input.actualImplementationSha256 ||
		treatment.eligibility !== "eligible_and_baseline_level_l0" || treatment.result.level !== "L1" ||
		treatment.result.reason !== "profile_reference" || treatment.result.scope !== "task" ||
		treatment.result.candidateLimit !== 20 || treatment.result.mmrLambda !== 1 || treatment.result.memoryKind !== "profile" ||
		treatment.changedTreatmentDefinition !== "actual_r0_level_l0_and_actual_r1_level_l1") {
		issues.push("r1_treatment_definition_invalid");
	}
	const projectIds = new Set<string>();
	for (const scenario of input.addendum.scenarios) {
		if (projectIds.has(scenario.runtimeProjectId)) issues.push("r1_project_scope_duplicate:" + scenario.scenarioId);
		projectIds.add(scenario.runtimeProjectId);
		if (!scenario.eligibleForProfileRouting || scenario.r1Policy !== "benchmark_profile_only_l1" ||
			scenario.configurationVersion !== treatment.configurationVersion || scenario.configurationHash !== treatment.configurationHash ||
			scenario.expectedRouterBaseline.level !== "L0") {
			issues.push("r1_scenario_treatment_mismatch:" + scenario.scenarioId);
		}
	}
}
