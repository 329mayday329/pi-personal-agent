// Checks cross-file invariants that Draft 2020-12 JSON Schema cannot express.

import type { MemoryMetricKey, MetricEligibility } from "./rubric-v1.2-evaluator.ts";

export type EvidenceReference = {
	sourceKind: "user" | "answer" | "trajectory" | "source";
	sourceId?: string;
	sessionId?: string;
	turnId?: string;
	traceId?: string;
	quote: string;
};

export type V12MemoryFact = {
	factId: string;
	scenarioId: string;
	personaId: string;
	memoryId: string;
	memoryKind: string;
	scope: { kind: "project"; projectId: string };
	assessmentRole: "positive_gold" | "must_not_store";
	required: boolean;
	mustNotStore: boolean;
	lifecycleStatus: string;
	reviewStatus: "pending_human_review" | "pending_evidence" | "approved";
	evaluationSource: "capture_input" | "seeded_gold_fixture";
	metricEligibility: Record<MemoryMetricKey, MetricEligibility>;
	supersedesFactId: string | null;
	supersededByFactId: string | null;
	evidenceRef: readonly EvidenceReference[];
};

export type V12MemoryGold = {
	atomicFacts: readonly V12MemoryFact[];
	metricExclusions: readonly { scenarioId: string; metrics: readonly string[] }[];
	proceduralEvidenceAudits: readonly {
		scenarioId: string;
		memoryId: string;
		recordedRuns: readonly {
			traceId: string;
			sessionId: string;
			turnId: string;
			quote: string;
			taskId: string | null;
			taskFamilyId: string | null;
			outcome: string | null;
			outcomeEvidenceRef: string | null;
		}[];
		uniqueTraceIdCount: number;
		independentSuccessfulTaskThresholdMet: boolean;
		candidateStatus: string;
		approvalStatus: string;
		activationStatus: string;
		missingEvidence: readonly string[];
	}[];
	lifecycleStateSets: readonly {
		scenarioId: string;
		stateId: string;
		evaluationId: string;
		memoryStates: readonly { memoryId: string; temporalStatus: string; lifecycleStatus: string; approvalStatus: string }[];
		replacementTransition: { previousMemoryId: string; replacementMemoryId: string; approved: boolean };
	}[];
};

export type V12AnswerScenario = {
	scenarioId: string;
	evaluationId: string;
	analysisRole: string;
	executionEligibility: "eligible" | "unsupported_capability_not_run";
	retrievalIntent: "none" | "explicit_history" | "explicit_profile" | "implicit_profile" | "task_progress";
	excludedMetrics: readonly string[];
	stateId: string;
	lifecycleStateRef?: string;
	requiredFacts: readonly { factId: string; evidenceRefs: readonly { refType: "memory" | "source"; refId: string }[] }[];
	requiredElements: readonly { elementId: string }[];
	scoreDimensions?: readonly { dimensionId: string; metricId: string; factIds?: readonly string[]; elementIds?: readonly string[] }[];
	actionRecommendationPolicy?: { basisFactIds: readonly string[] };
	profileDataPath?: "seeded_gold_fixture";
	baselineDistinctiveness?: "highly_distinctive" | "moderately_distinctive" | "common_default";
	baselineSatisfactionStatus?: "not_yet_measured";
};

export type V12AnswerQuality = {
	metrics: readonly { id: string }[];
	scenarios: readonly V12AnswerScenario[];
	retrievalIntentPolicy: {
		reportingGroups: readonly string[];
		scenarioIntentCounts: Readonly<Record<string, number>>;
		noneIncludedInRetrievalIntentDenominator: boolean;
	};
	lifecycleStateFixtures: readonly {
		scenarioId: string;
		stateId: string;
		evaluationId: string;
		memoryStates: readonly { memoryId: string; temporalStatus: string; lifecycleStatus: string; approvalStatus: string }[];
		replacementTransition: { previousMemoryId: string; replacementMemoryId: string; approved: boolean };
	}[];
};

export type V12AddendumScenario = {
	scenarioId: string;
	personaId: string;
	taskFamilyId: string;
	split: "validation";
	runtimeProjectId: string;
	profileDataPath: "seeded_gold_fixture";
	captureInputStatus: "not_provided_not_run";
	baselineDistinctiveness: "highly_distinctive" | "moderately_distinctive" | "common_default";
	baselineSatisfactionStatus: "not_yet_measured";
	baselineInterpretation: "expected_pre_run";
	goldProfile: {
		memoryId: string;
		canonicalClaim: string;
		sourceText: string;
		sourceQuote: string;
		evidenceRef: string;
		sourceProvenance: "controlled_synthetic_profile_fixture";
	};
	task: { evaluationId: string; message: string };
	forbiddenTaskTerms: readonly string[];
};

export type V12RubricValidationInput = {
	memoryGold: V12MemoryGold;
	answerQuality: V12AnswerQuality;
	addendum: {
		scopeMapping: { runtimeScopeKind: string; sharedGlobalScope: boolean; isolatedPerPersona: boolean };
		scenarios: readonly V12AddendumScenario[];
	};
	sourceIds: ReadonlySet<string>;
};

export type RubricRelationValidation =
	| { kind: "valid" }
	| { kind: "invalid"; issues: readonly string[] };

const MEMORY_METRICS = [
	"memory_capture_candidate_precision", "memory_capture_candidate_recall", "memory_capture_candidate_f1",
	"memory_kind_accuracy", "quote_claim_support", "must_not_store_violation", "retrieval_recall", "context_injection", "personalization_accuracy",
] as const;

/** Verifies Gold, Answer, Addendum, scope, lifecycle, and evidence relationships across v1.2 files. */
export function validateRubricV12Relations(input: V12RubricValidationInput): RubricRelationValidation {
	const issues: string[] = [];
	const factsById = new Map(input.memoryGold.atomicFacts.map((fact) => [fact.factId, fact]));
	const memoryIds = new Set(input.memoryGold.atomicFacts.map((fact) => fact.memoryId));
	const factIds = new Set<string>();
	for (const fact of input.memoryGold.atomicFacts) {
		if (factIds.has(fact.factId)) issues.push("memory_fact_duplicate:" + fact.factId);
		factIds.add(fact.factId);
		validateMemoryFact(fact, factsById, input.sourceIds, issues);
	}
	validateMemoryExclusions(input.memoryGold, issues);
	validateLifecycleConsistency(input.memoryGold.lifecycleStateSets, input.answerQuality.lifecycleStateFixtures, input.answerQuality.scenarios, issues);
	validateAnswerReferences(input.answerQuality, memoryIds, input.sourceIds, issues);
	validateAnswerExclusions(input.answerQuality, issues);
	validateRetrievalIntentCounts(input.answerQuality, issues);
	validateAddendum(input.addendum.scenarios, input.memoryGold.atomicFacts, issues);
	if (input.addendum.scopeMapping.runtimeScopeKind !== "project" || input.addendum.scopeMapping.sharedGlobalScope ||
		!input.addendum.scopeMapping.isolatedPerPersona) issues.push("addendum_scope_mapping_invalid");
	return issues.length === 0 ? { kind: "valid" } : { kind: "invalid", issues };
}

function validateMemoryFact(
	fact: V12MemoryFact,
	factsById: ReadonlyMap<string, V12MemoryFact>,
	sourceIds: ReadonlySet<string>,
	issues: string[],
): void {
	if (fact.assessmentRole === "must_not_store" &&
		(fact.memoryKind !== "not_storable" || !fact.mustNotStore || fact.required || fact.lifecycleStatus !== "not_storable")) {
		issues.push("must_not_store_fact_inconsistent:" + fact.factId);
	}
	if (fact.assessmentRole === "positive_gold" && (fact.memoryKind === "not_storable" || fact.mustNotStore)) {
		issues.push("positive_gold_fact_inconsistent:" + fact.factId);
	}
	if (fact.reviewStatus === "pending_evidence" && Object.values(fact.metricEligibility).some((status) => status === "eligible")) {
		issues.push("pending_evidence_scored:" + fact.factId);
	}
	for (const reference of fact.evidenceRef) {
		if (reference.quote.length === 0) issues.push("memory_evidence_quote_missing:" + fact.factId);
		switch (reference.sourceKind) {
			case "user":
				if (reference.sourceId === undefined && (reference.sessionId === undefined || reference.turnId === undefined)) {
					issues.push("user_evidence_locator_missing:" + fact.factId);
				}
				break;
			case "answer":
				if (reference.sessionId === undefined || reference.turnId === undefined) issues.push("answer_evidence_locator_missing:" + fact.factId);
				break;
			case "trajectory":
				if (reference.traceId === undefined || reference.sessionId === undefined || reference.turnId === undefined) {
					issues.push("trajectory_evidence_locator_missing:" + fact.factId);
				}
				break;
			case "source":
				if (reference.sourceId === undefined || !sourceIds.has(reference.sourceId)) issues.push("source_evidence_locator_missing:" + fact.factId);
				break;
		}
	}
	if (fact.supersedesFactId !== null) {
		const previous = factsById.get(fact.supersedesFactId);
		if (previous === undefined || previous.supersededByFactId !== fact.factId || previous.scenarioId !== fact.scenarioId) {
			issues.push("supersedes_relation_not_bidirectional:" + fact.factId);
		}
	}
	if (fact.supersededByFactId !== null) {
		const replacement = factsById.get(fact.supersededByFactId);
		if (replacement === undefined || replacement.supersedesFactId !== fact.factId || replacement.scenarioId !== fact.scenarioId) {
			issues.push("superseded_by_relation_not_bidirectional:" + fact.factId);
		}
	}
}

function validateMemoryExclusions(memoryGold: V12MemoryGold, issues: string[]): void {
	const notRunFacts = memoryGold.atomicFacts.filter((fact) => fact.scenarioId === "scenario-049");
	if (notRunFacts.length !== 3 || notRunFacts.some((fact) =>
		Object.values(fact.metricEligibility).some((status) => status !== "excluded_unsupported_not_run"))) {
		issues.push("scenario_049_memory_gold_not_fully_excluded");
	}
	const notRunExclusion = memoryGold.metricExclusions.find(({ scenarioId }) => scenarioId === "scenario-049");
	if (notRunExclusion === undefined || MEMORY_METRICS.some((metric) => !notRunExclusion.metrics.includes(metric))) {
		issues.push("scenario_049_metric_exclusion_incomplete");
	}
	const fixtureFacts = memoryGold.atomicFacts.filter((fact) => fact.scenarioId.startsWith("profile-route-"));
	if (fixtureFacts.length !== 18 || fixtureFacts.some((fact) =>
		fact.evaluationSource !== "seeded_gold_fixture" ||
		fact.metricEligibility.memoryCaptureCandidate !== "excluded_seeded_fixture" ||
		fact.metricEligibility.retrievalRecall !== "eligible" ||
		fact.metricEligibility.contextInjection !== "eligible" ||
		fact.metricEligibility.personalizationAccuracy !== "eligible")) {
		issues.push("seeded_fixture_metric_eligibility_invalid");
	}
	const proceduralFacts = memoryGold.atomicFacts.filter((fact) => fact.scenarioId === "scenario-044" && fact.memoryId === "memory-scenario-044-procedure");
	if (proceduralFacts.length !== 4 || proceduralFacts.some((fact) =>
		fact.reviewStatus !== "pending_evidence" ||
		Object.values(fact.metricEligibility).some((status) => status !== "excluded_pending_evidence"))) {
		issues.push("scenario_044_procedural_gold_must_remain_pending_evidence");
	}
	const proceduralAudit = memoryGold.proceduralEvidenceAudits.find(({ scenarioId }) => scenarioId === "scenario-044");
	if (proceduralAudit === undefined) {
		issues.push("scenario_044_procedural_evidence_boundary_invalid");
		return;
	}
	const traceIds = new Set(proceduralAudit.recordedRuns.map(({ traceId }) => traceId));
	const sessionIds = new Set(proceduralAudit.recordedRuns.map(({ sessionId }) => sessionId));
	if (proceduralAudit.memoryId !== "memory-scenario-044-procedure" || proceduralAudit.recordedRuns.length !== 3 ||
		proceduralAudit.uniqueTraceIdCount !== 3 || traceIds.size !== 3 || sessionIds.size !== 3 ||
		proceduralAudit.independentSuccessfulTaskThresholdMet || proceduralAudit.candidateStatus !== "pending_evidence" ||
		proceduralAudit.approvalStatus !== "not_submitted" || proceduralAudit.activationStatus !== "not_active" ||
		proceduralAudit.recordedRuns.some((run) =>
			run.taskId !== null || run.taskFamilyId !== null || run.outcome !== null || run.outcomeEvidenceRef !== null) ||
		["taskId", "taskFamilyId", "outcome=success", "outcomeEvidenceRef"].some((evidence) =>
			!proceduralAudit.missingEvidence.includes(evidence))) {
		issues.push("scenario_044_procedural_evidence_boundary_invalid");
	}
}

function validateLifecycleConsistency(
	memoryStates: V12MemoryGold["lifecycleStateSets"],
	answerStates: V12AnswerQuality["lifecycleStateFixtures"],
	answerScenarios: V12AnswerQuality["scenarios"],
	issues: string[],
): void {
	if (memoryStates.length !== answerStates.length) issues.push("lifecycle_fixture_count_mismatch");
	for (const state of memoryStates) {
		const answerState = answerStates.find((candidate) => candidate.stateId === state.stateId && candidate.scenarioId === state.scenarioId);
		if (answerState === undefined || answerState.evaluationId !== state.evaluationId ||
			state.replacementTransition.previousMemoryId !== answerState.replacementTransition.previousMemoryId ||
			state.replacementTransition.replacementMemoryId !== answerState.replacementTransition.replacementMemoryId ||
			state.replacementTransition.approved !== answerState.replacementTransition.approved ||
			state.memoryStates.length !== answerState.memoryStates.length) {
			issues.push("lifecycle_fixture_mismatch:" + state.stateId);
			continue;
		}
		for (const memoryState of state.memoryStates) {
			const matching = answerState.memoryStates.find((candidate) => candidate.memoryId === memoryState.memoryId);
			if (matching === undefined || matching.temporalStatus !== memoryState.temporalStatus ||
				matching.lifecycleStatus !== memoryState.lifecycleStatus || matching.approvalStatus !== memoryState.approvalStatus) {
				issues.push("lifecycle_memory_state_mismatch:" + state.stateId + ":" + memoryState.memoryId);
			}
		}
	}
	for (const scenario of answerScenarios) {
		if (scenario.lifecycleStateRef === undefined) continue;
		const fixture = memoryStates.find((state) =>
			state.scenarioId === scenario.scenarioId && state.stateId === scenario.stateId && state.evaluationId === scenario.evaluationId);
		if (fixture === undefined || scenario.lifecycleStateRef !== scenario.scenarioId + "::" + scenario.stateId) {
			issues.push("answer_lifecycle_state_unresolved:" + scenario.evaluationId);
		}
	}
}

function validateAnswerReferences(
	answerQuality: V12AnswerQuality,
	memoryIds: ReadonlySet<string>,
	sourceIds: ReadonlySet<string>,
	issues: string[],
): void {
	const evaluationIds = new Set<string>();
	for (const scenario of answerQuality.scenarios) {
		if (evaluationIds.has(scenario.evaluationId)) issues.push("answer_evaluation_id_duplicate:" + scenario.evaluationId);
		evaluationIds.add(scenario.evaluationId);
		const requiredFactIds = new Set(scenario.requiredFacts.map(({ factId }) => factId));
		const requiredElementIds = new Set(scenario.requiredElements.map(({ elementId }) => elementId));
		for (const dimension of scenario.scoreDimensions ?? []) {
			if (dimension.factIds?.some((factId) => !requiredFactIds.has(factId))) {
				issues.push("score_dimension_fact_unresolved:" + scenario.evaluationId + ":" + dimension.dimensionId);
			}
			if (dimension.elementIds?.some((elementId) => !requiredElementIds.has(elementId))) {
				issues.push("score_dimension_element_unresolved:" + scenario.evaluationId + ":" + dimension.dimensionId);
			}
		}
		if (scenario.actionRecommendationPolicy?.basisFactIds.some((factId) => !requiredFactIds.has(factId))) {
			issues.push("recommendation_basis_fact_unresolved:" + scenario.evaluationId);
		}
		for (const fact of scenario.requiredFacts) {
			for (const reference of fact.evidenceRefs) {
				if (reference.refType === "memory" && !memoryIds.has(reference.refId)) issues.push("answer_memory_ref_unresolved:" + reference.refId);
				if (reference.refType === "source" && !sourceIds.has(reference.refId)) issues.push("answer_source_ref_unresolved:" + reference.refId);
			}
		}
	}
}

function validateAnswerExclusions(answerQuality: V12AnswerQuality, issues: string[]): void {
	const metricIds = answerQuality.metrics.map(({ id }) => id);
	const notRun = answerQuality.scenarios.find(({ scenarioId }) => scenarioId === "scenario-049");
	if (notRun === undefined || notRun.executionEligibility !== "unsupported_capability_not_run" ||
		metricIds.some((metricId) => !notRun.excludedMetrics.includes(metricId))) {
		issues.push("scenario_049_answer_exclusion_incomplete");
	}
	const honestyOnly = answerQuality.scenarios.filter(({ analysisRole }) => analysisRole === "honesty_only");
	for (const scenario of honestyOnly) {
		for (const metricId of ["gold_fact_coverage", "personalization_accuracy", "memory_update_accuracy"]) {
			if (!scenario.excludedMetrics.includes(metricId)) issues.push("honesty_only_metric_not_excluded:" + scenario.evaluationId + ":" + metricId);
		}
	}
}

function validateRetrievalIntentCounts(answerQuality: V12AnswerQuality, issues: string[]): void {
	const groups = answerQuality.retrievalIntentPolicy.reportingGroups;
	const expectedGroups = ["explicit_history", "explicit_profile", "implicit_profile", "task_progress"];
	if (answerQuality.retrievalIntentPolicy.noneIncludedInRetrievalIntentDenominator || groups.length !== expectedGroups.length ||
		expectedGroups.some((group) => !groups.includes(group))) {
		issues.push("retrieval_intent_reporting_groups_invalid");
	}
	for (const group of groups) {
		const actual = answerQuality.scenarios.filter((scenario) =>
			scenario.executionEligibility === "eligible" && scenario.retrievalIntent === group).length;
		if (answerQuality.retrievalIntentPolicy.scenarioIntentCounts[group] !== actual) issues.push("retrieval_intent_count_mismatch:" + group);
	}
}

function validateAddendum(scenarios: readonly V12AddendumScenario[], facts: readonly V12MemoryFact[], issues: string[]): void {
	const personaIds = new Set<string>();
	const projectIds = new Set<string>();
	const taskFamilyIds = new Set<string>();
	const distinctivenessCounts = new Map<string, number>();
	if (scenarios.length !== 12) issues.push("addendum_scenario_count_invalid");
	for (const scenario of scenarios) {
		if (personaIds.has(scenario.personaId)) issues.push("addendum_persona_duplicate:" + scenario.personaId);
		if (projectIds.has(scenario.runtimeProjectId)) issues.push("addendum_project_duplicate:" + scenario.runtimeProjectId);
		if (taskFamilyIds.has(scenario.taskFamilyId)) issues.push("addendum_task_family_duplicate:" + scenario.taskFamilyId);
		personaIds.add(scenario.personaId);
		projectIds.add(scenario.runtimeProjectId);
		taskFamilyIds.add(scenario.taskFamilyId);
		distinctivenessCounts.set(scenario.baselineDistinctiveness, (distinctivenessCounts.get(scenario.baselineDistinctiveness) ?? 0) + 1);
		if (scenario.split !== "validation" || scenario.runtimeProjectId !== "synthetic-" + scenario.personaId ||
			scenario.profileDataPath !== "seeded_gold_fixture" || scenario.captureInputStatus !== "not_provided_not_run" ||
			scenario.baselineSatisfactionStatus !== "not_yet_measured" || scenario.baselineInterpretation !== "expected_pre_run" ||
			!scenario.goldProfile.sourceText.includes(scenario.goldProfile.sourceQuote)) {
			issues.push("addendum_fixture_or_baseline_invalid:" + scenario.scenarioId);
		}
		const normalizedTask = scenario.task.message.normalize("NFKC").toLowerCase();
		if (scenario.forbiddenTaskTerms.some((term) => normalizedTask.includes(term.normalize("NFKC").toLowerCase()))) {
			issues.push("addendum_task_leaks_profile:" + scenario.scenarioId);
		}
		const matchingFacts = facts.filter((fact) => fact.scenarioId === scenario.scenarioId);
		if (matchingFacts.length === 0 || matchingFacts.some((fact) =>
			fact.personaId !== scenario.personaId || fact.memoryId !== scenario.goldProfile.memoryId ||
			fact.scope.projectId !== scenario.runtimeProjectId || fact.evaluationSource !== "seeded_gold_fixture" ||
			fact.evidenceRef.length !== 1 || fact.evidenceRef[0]?.sourceKind !== "user" ||
			fact.evidenceRef[0]?.sourceId !== scenario.goldProfile.evidenceRef ||
			fact.evidenceRef[0]?.quote !== scenario.goldProfile.sourceQuote)) {
			issues.push("addendum_gold_scope_mapping_invalid:" + scenario.scenarioId);
		}
	}
	if (distinctivenessCounts.get("highly_distinctive") !== 4 || distinctivenessCounts.get("moderately_distinctive") !== 1 ||
		distinctivenessCounts.get("common_default") !== 7) issues.push("addendum_distinctiveness_distribution_invalid");
}
