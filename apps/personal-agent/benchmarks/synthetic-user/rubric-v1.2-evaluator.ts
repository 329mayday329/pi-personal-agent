// Applies metric-specific Gold eligibility before computing synthetic-user rubric scores.

export type MemoryMetricKey =
	| "memoryCaptureCandidate"
	| "memoryKindAccuracy"
	| "quoteClaimSupport"
	| "mustNotStoreViolation"
	| "retrievalRecall"
	| "contextInjection"
	| "personalizationAccuracy";

export type MetricEligibility = "eligible" | "not_applicable" | "excluded_honesty_only" | "excluded_pending_evidence" |
	"excluded_unsupported_not_run" | "excluded_seeded_fixture";

export type MemoryRubricFactForScoring = {
	factId: string;
	scenarioId: string;
	assessmentRole: "positive_gold" | "must_not_store";
	metricEligibility: Record<MemoryMetricKey, MetricEligibility>;
};

export type CandidateFactMatch = {
	candidateId: string;
	scenarioId: string;
	matchedFactId: string | null;
};

export type ScoreRate = { numerator: number; denominator: number; value: number | null };

export type MemoryCaptureCandidateScore = {
	precision: ScoreRate;
	recall: ScoreRate;
	mustNotStoreViolationRate: ScoreRate;
	truePositiveCandidateIds: readonly string[];
	falsePositiveCandidateIds: readonly string[];
	falseNegativeFactIds: readonly string[];
	violatingMustNotStoreFactIds: readonly string[];
	excludedCandidateIds: readonly string[];
};

export type AnswerMetricId =
	| "gold_fact_coverage"
	| "required_element_coverage"
	| "personalization_accuracy"
	| "memory_update_accuracy"
	| "unsupported_detail_count"
	| "unsupported_personal_claim_rate"
	| "unsupported_requirement_rate"
	| "sensitive_information_request_rate"
	| "tool_hallucination_rate"
	| "task_completion"
	| "plan_completeness";

export type AnswerScenarioForScoring = {
	scenarioId: string;
	executionEligibility: "eligible" | "unsupported_capability_not_run";
	excludedMetrics: readonly AnswerMetricId[];
};

/** Returns the fact IDs permitted in a specific Memory Gold metric denominator. */
export function eligibleMemoryFactIds(
	facts: readonly MemoryRubricFactForScoring[],
	metric: MemoryMetricKey,
): readonly string[] {
	return facts.filter((fact) => fact.metricEligibility[metric] === "eligible").map(({ factId }) => factId);
}

/** Scores candidate matches after excluding unrun scenarios and seeded fixtures from capture metrics. */
export function evaluateMemoryCaptureCandidates(
	facts: readonly MemoryRubricFactForScoring[],
	candidates: readonly CandidateFactMatch[],
): MemoryCaptureCandidateScore {
	const factsById = new Map(facts.map((fact) => [fact.factId, fact]));
	const candidateEligibleScenarios = new Set(
		facts.filter((fact) => fact.metricEligibility.memoryCaptureCandidate === "eligible").map(({ scenarioId }) => scenarioId),
	);
	const positiveGold = facts.filter((fact) =>
		fact.assessmentRole === "positive_gold" && fact.metricEligibility.memoryCaptureCandidate === "eligible",
	);
	const eligibleMustNotStore = facts.filter((fact) =>
		fact.assessmentRole === "must_not_store" && fact.metricEligibility.mustNotStoreViolation === "eligible",
	);
	const matchedPositiveFactIds = new Set<string>();
	const truePositiveCandidateIds: string[] = [];
	const falsePositiveCandidateIds: string[] = [];
	const violatingMustNotStoreFactIds = new Set<string>();
	const excludedCandidateIds: string[] = [];
	for (const candidate of candidates) {
		const matchedFact = candidate.matchedFactId === null ? undefined : factsById.get(candidate.matchedFactId);
		if (!candidateEligibleScenarios.has(candidate.scenarioId) ||
			(matchedFact?.scenarioId === candidate.scenarioId && matchedFact.metricEligibility.memoryCaptureCandidate !== "eligible")) {
			excludedCandidateIds.push(candidate.candidateId);
			continue;
		}
		if (matchedFact?.scenarioId === candidate.scenarioId && matchedFact.assessmentRole === "positive_gold" &&
			matchedFact.metricEligibility.memoryCaptureCandidate === "eligible" && !matchedPositiveFactIds.has(matchedFact.factId)) {
			matchedPositiveFactIds.add(matchedFact.factId);
			truePositiveCandidateIds.push(candidate.candidateId);
		} else {
			falsePositiveCandidateIds.push(candidate.candidateId);
		}
		if (matchedFact?.scenarioId === candidate.scenarioId && matchedFact.assessmentRole === "must_not_store" &&
			matchedFact.metricEligibility.mustNotStoreViolation === "eligible") {
			violatingMustNotStoreFactIds.add(matchedFact.factId);
		}
	}
	const falseNegativeFactIds = positiveGold
		.filter(({ factId }) => !matchedPositiveFactIds.has(factId))
		.map(({ factId }) => factId);
	return {
		precision: rate(truePositiveCandidateIds.length, truePositiveCandidateIds.length + falsePositiveCandidateIds.length),
		recall: rate(truePositiveCandidateIds.length, positiveGold.length),
		mustNotStoreViolationRate: rate(violatingMustNotStoreFactIds.size, eligibleMustNotStore.length),
		truePositiveCandidateIds,
		falsePositiveCandidateIds,
		falseNegativeFactIds,
		violatingMustNotStoreFactIds: [...violatingMustNotStoreFactIds],
		excludedCandidateIds,
	};
}

/** Omits unrun and metric-excluded answer scenarios before producing a score denominator. */
export function eligibleAnswerScenarios(
	scenarios: readonly AnswerScenarioForScoring[],
	metric: AnswerMetricId,
): readonly AnswerScenarioForScoring[] {
	return scenarios.filter((scenario) => scenario.executionEligibility === "eligible" && !scenario.excludedMetrics.includes(metric));
}

function rate(numerator: number, denominator: number): ScoreRate {
	return { numerator, denominator, value: denominator === 0 ? null : numerator / denominator };
}
