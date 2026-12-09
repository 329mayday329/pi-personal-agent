// Verifies v1.2 rubric schemas, cross-file rules, evaluator exclusions, and Fake Runtime isolation.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Ajv2020 } from "ajv/dist/2020.js";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryEngine } from "../src/memory-engine.ts";
import { routeMemoryRetrieval } from "../src/retrieval-router.ts";
import { applyBenchmarkProfileOnlyL1 } from "../src/synthetic-user-profile-routing-addendum.ts";
import {
	evaluateMemoryCaptureCandidates,
	eligibleAnswerScenarios,
	eligibleMemoryFactIds,
	type AnswerMetricId,
	type CandidateFactMatch,
	type MemoryRubricFactForScoring,
} from "../benchmarks/synthetic-user/rubric-v1.2-evaluator.ts";
import {
	validateRubricV12Relations,
	type V12RubricValidationInput,
} from "../benchmarks/synthetic-user/rubric-v1.2-validator.ts";

const benchmarkDirectory = new URL("../benchmarks/synthetic-user/", import.meta.url);
const memoryRubricUrl = new URL("memory-gold-rubric.v1.2.draft.json", benchmarkDirectory);
const answerRubricUrl = new URL("answer-quality-rubric.v1.2.draft.json", benchmarkDirectory);
const addendumUrl = new URL("profile-routing-addendum.v1.2.draft.json", benchmarkDirectory);
const schemaUrl = new URL("synthetic-user-rubrics.v1.2.schema.json", benchmarkDirectory);
const validationUrl = new URL("synthetic-user-suite.validation.v1.json", benchmarkDirectory);
const addendumV11Url = new URL("profile-routing-addendum.v1.1.draft.json", benchmarkDirectory);

type JsonRecord = Record<string, unknown>;

async function readJson(url: URL): Promise<JsonRecord> {
	return JSON.parse(await readFile(url, "utf8")) as JsonRecord;
}

function hash(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

test("v1.2 Draft 2020-12 schema validates all three artifacts and gates state transitions", async () => {
	const schema = await readJson(schemaUrl);
	assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
	const validator = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
	const memory = await readJson(memoryRubricUrl);
	const answer = await readJson(answerRubricUrl);
	const addendum = await readJson(addendumUrl);
	for (const artifact of [memory, answer, addendum]) assert.equal(validator(artifact), true, JSON.stringify(validator.errors));

	const reviewedMemory = structuredClone(memory);
	reviewedMemory.status = "reviewed";
	reviewedMemory.reviewPolicy = { preferredReviewers: 2, reviewMode: "single_rater", finalScoresAllowed: false };
	reviewedMemory.reviewRecords = [{ reviewerId: "reviewer-1", reviewedAt: "2026-12-09", decision: "approved", note: "单人审核" }];
	assert.equal(validator(reviewedMemory), true, JSON.stringify(validator.errors));
	const approvedMemory = structuredClone(reviewedMemory);
	approvedMemory.status = "approved";
	(approvedMemory.reviewPolicy as JsonRecord).finalScoresAllowed = true;
	for (const fact of approvedMemory.atomicFacts as JsonRecord[]) {
		if (fact.reviewStatus !== "pending_evidence") fact.reviewStatus = "approved";
	}
	assert.equal(validator(approvedMemory), true, JSON.stringify(validator.errors));

	const unreviewedApprovedMemory = structuredClone(memory);
	unreviewedApprovedMemory.status = "approved";
	unreviewedApprovedMemory.reviewPolicy = { preferredReviewers: 2, reviewMode: "two_rater", finalScoresAllowed: true };
	assert.equal(validator(unreviewedApprovedMemory), false);

	const approvedAnswer = structuredClone(answer);
	approvedAnswer.status = "approved";
	approvedAnswer.reviewPolicy = { preferredReviewers: 2, reviewMode: "two_rater", finalScoresAllowed: true };
	approvedAnswer.reviewRecords = [
		{ reviewerId: "reviewer-1", reviewedAt: "2026-12-09", decision: "approved", note: "审核完成" },
		{ reviewerId: "reviewer-2", reviewedAt: "2026-12-09", decision: "approved", note: "审核完成" },
	];
	for (const scenario of approvedAnswer.scenarios as JsonRecord[]) scenario.scoreStatus = "approved_ready_for_scoring";
	assert.equal(validator(approvedAnswer), true, JSON.stringify(validator.errors));
});

test("v1.2 source hashes and all 56 Gold quotes resolve to Validation or Addendum sources", async () => {
	const validationBytes = await readFile(validationUrl);
	const addendumV11Bytes = await readFile(addendumV11Url);
	const addendumBytes = await readFile(addendumUrl);
	const expectedValidationHash = hash(validationBytes);
	const expectedAddendumHash = hash(addendumBytes);
	const memory = await readJson(memoryRubricUrl);
	const answer = await readJson(answerRubricUrl);
	const addendum = await readJson(addendumUrl);
	const sourceArtifacts = [
		{ file: "synthetic-user-suite.validation.v1.json", sha256: expectedValidationHash },
		{ file: "profile-routing-addendum.v1.2.draft.json", sha256: expectedAddendumHash },
	];
	for (const artifact of [memory, answer]) assert.deepEqual(artifact.sourceArtifacts, sourceArtifacts);
	assert.deepEqual(addendum.sourceArtifacts, [
		{ file: "synthetic-user-suite.validation.v1.json", sha256: expectedValidationHash },
		{ file: "profile-routing-addendum.v1.1.draft.json", sha256: hash(addendumV11Bytes) },
	]);
	assert.equal(memory.noTestGoldLoaded, true);
	assert.equal(answer.noTestGoldLoaded, true);
	assert.equal(addendum.noTestGoldLoaded, true);

	const validation = JSON.parse(validationBytes.toString("utf8")) as JsonRecord;
	const legacyAddendum = JSON.parse(addendumV11Bytes.toString("utf8")) as JsonRecord;
	const suiteScenarios = validation.scenarios as JsonRecord[];
	const legacyAddendumScenarios = legacyAddendum.scenarios as JsonRecord[];
	const addendumScenarios = addendum.scenarios as JsonRecord[];
	const facts = memory.atomicFacts as JsonRecord[];
	let evidenceCount = 0;
	let validationEvidenceCount = 0;
	let legacyAddendumEvidenceCount = 0;
	let newFixtureEvidenceCount = 0;
	for (const fact of facts) {
		const scenarioId = fact.scenarioId as string;
		const memoryId = fact.memoryId as string;
		let expectedEvidence: JsonRecord[];
		if (scenarioId.startsWith("profile-route-")) {
			const legacyScenario = legacyAddendumScenarios.find((candidate) => candidate.scenarioId === scenarioId);
			const scenario = legacyScenario ?? addendumScenarios.find((candidate) => candidate.scenarioId === scenarioId);
			assert.ok(scenario, scenarioId);
			const profile = scenario.goldProfile as JsonRecord;
			expectedEvidence = [{ sourceKind: "user", sourceId: profile.evidenceRef, quote: profile.sourceQuote }];
		} else {
			const scenario = suiteScenarios.find((candidate) => candidate.scenarioId === scenarioId);
			assert.ok(scenario, scenarioId);
			const memories = scenario.goldMemories as JsonRecord[];
			const forbidden = scenario.mustNotStore as JsonRecord[];
			const source = fact.assessmentRole === "must_not_store"
				? forbidden.find((candidate) => candidate.itemId === memoryId)
				: memories.find((candidate) => candidate.memoryId === memoryId);
			assert.ok(source, scenarioId + ":" + memoryId);
			const supportingRuns = source.supportingRuns as JsonRecord[] | undefined;
			expectedEvidence = fact.assessmentRole === "must_not_store"
				? [{ sourceKind: "user", sessionId: source.sourceSessionId, turnId: source.sourceTurnId, quote: source.sourceQuote }]
				: supportingRuns === undefined
					? [{
						sourceKind: source.sourceKind,
						...(source.sourceId === undefined ? {} : { sourceId: source.sourceId }),
						...(source.sourceSessionId === undefined ? {} : { sessionId: source.sourceSessionId }),
						...(source.sourceTurnId === undefined ? {} : { turnId: source.sourceTurnId }),
						quote: source.sourceQuote,
					}]
					: supportingRuns.map((run) => ({
						sourceKind: "trajectory",
						traceId: run.traceId,
						sessionId: run.sessionId,
						turnId: run.turnId,
						quote: run.quote,
					}));
		}
		if (scenarioId.startsWith("profile-route-")) {
			if (legacyAddendumScenarios.some((scenario) => scenario.scenarioId === scenarioId)) {
				legacyAddendumEvidenceCount += expectedEvidence.length;
			} else newFixtureEvidenceCount += expectedEvidence.length;
		} else validationEvidenceCount += expectedEvidence.length;
		const unmatchedExpectedEvidence = [...expectedEvidence];
		for (const reference of fact.evidenceRef as JsonRecord[]) {
			evidenceCount++;
			const matchingIndex = unmatchedExpectedEvidence.findIndex((expected) =>
				["sourceKind", "sourceId", "traceId", "sessionId", "turnId", "quote"].every((key) => reference[key] === expected[key]));
			assert.notEqual(matchingIndex, -1, fact.factId as string);
			unmatchedExpectedEvidence.splice(matchingIndex, 1);
		}
		assert.equal(unmatchedExpectedEvidence.length, 0, fact.factId as string);
	}
	assert.equal(facts.length, 48);
	assert.equal(evidenceCount, 56);
	assert.equal(validationEvidenceCount, 38);
	assert.equal(legacyAddendumEvidenceCount, 14);
	assert.equal(newFixtureEvidenceCount, 4);
});

test("custom cross-file validator rejects invalid lifecycle, source, scope, and eligibility relationships", async () => {
	const [memory, answer, addendum, validation] = await Promise.all([
		readJson(memoryRubricUrl), readJson(answerRubricUrl), readJson(addendumUrl), readJson(validationUrl),
	]);
	const sourceIds = new Set((validation.scenarios as JsonRecord[]).flatMap((scenario) =>
		(scenario.evaluationTasks as JsonRecord[]).flatMap((task) => task.sourceIds as string[] ?? [])));
	const input = { memoryGold: memory, answerQuality: answer, addendum, sourceIds } as unknown as V12RubricValidationInput;
	const result = validateRubricV12Relations(input);
	assert.deepEqual(result, { kind: "valid" });
	const proceduralFacts = input.memoryGold.atomicFacts.filter((fact) => fact.scenarioId === "scenario-044" && fact.memoryId === "memory-scenario-044-procedure");
	assert.equal(proceduralFacts.length, 4);
	assert.ok(proceduralFacts.every((fact) => fact.reviewStatus === "pending_evidence" &&
		Object.values(fact.metricEligibility).every((status) => status === "excluded_pending_evidence")));
	const fabricatedProceduralEvidence = structuredClone(input);
	const proceduralAudit = fabricatedProceduralEvidence.memoryGold.proceduralEvidenceAudits.find(({ scenarioId }) => scenarioId === "scenario-044");
	assert.ok(proceduralAudit?.recordedRuns[0]);
	proceduralAudit.recordedRuns[0].taskId = "invented-task-id";
	const proceduralEvidenceResult = validateRubricV12Relations(fabricatedProceduralEvidence);
	assert.equal(proceduralEvidenceResult.kind, "invalid");
	if (proceduralEvidenceResult.kind === "invalid") {
		assert.ok(proceduralEvidenceResult.issues.includes("scenario_044_procedural_evidence_boundary_invalid"));
	}
	const answerRows = answer.scenarios as JsonRecord[];
	const scenario009 = answerRows.find((scenario) => scenario.scenarioId === "scenario-009");
	const scenario014 = answerRows.find((scenario) => scenario.scenarioId === "scenario-014");
	assert.ok(scenario009 && scenario014);
	assert.deepEqual((scenario009.actionRecommendationPolicy as JsonRecord).basisFactIds, ["recalls-goal", "recalls-progress"]);
	assert.equal((scenario009.actionRecommendationPolicy as JsonRecord).mustNotClaimActionExecuted, true);
	assert.deepEqual((scenario014.scoreDimensions as JsonRecord[]).map(({ dimensionId }) => dimensionId), ["memory_constraint_recall", "plan_completeness"]);
	assert.equal((scenario014.requiredElements as JsonRecord[]).length, 3);
	const profileRoutes = (addendum.scenarios as JsonRecord[]).filter((scenario) => String(scenario.scenarioId).startsWith("profile-route-"));
	assert.equal(profileRoutes.length, 12);
	assert.equal(profileRoutes.filter((scenario) => scenario.baselineDistinctiveness === "highly_distinctive").length, 4);
	assert.equal(profileRoutes.filter((scenario) => scenario.baselineDistinctiveness === "moderately_distinctive").length, 1);
	assert.equal(profileRoutes.filter((scenario) => scenario.baselineDistinctiveness === "common_default").length, 7);
	assert.ok(profileRoutes.every((scenario) => scenario.baselineSatisfactionStatus === "not_yet_measured"));

	const brokenLifecycle = structuredClone(input);
	const oldPreference = brokenLifecycle.memoryGold.atomicFacts.find((fact) => fact.memoryId === "memory-scenario-034-old");
	assert.ok(oldPreference);
	oldPreference.supersededByFactId = null;
	const lifecycleResult = validateRubricV12Relations(brokenLifecycle);
	assert.equal(lifecycleResult.kind, "invalid");
	const newPreference = brokenLifecycle.memoryGold.atomicFacts.find((fact) => fact.memoryId === "memory-scenario-034-current");
	assert.ok(newPreference);
	if (lifecycleResult.kind === "invalid") assert.ok(lifecycleResult.issues.includes("supersedes_relation_not_bidirectional:" + newPreference.factId));

	const brokenEvidence = structuredClone(input);
	const invalidFact = brokenEvidence.memoryGold.atomicFacts[0];
	assert.ok(invalidFact);
	invalidFact.evidenceRef = [{ sourceKind: "trajectory", quote: "缺失 Trace、Session 和 Turn 定位" }];
	const evidenceResult = validateRubricV12Relations(brokenEvidence);
	assert.equal(evidenceResult.kind, "invalid");
	if (evidenceResult.kind === "invalid") assert.ok(evidenceResult.issues.some((issue) => issue.startsWith("trajectory_evidence_locator_missing:")));

	const brokenProfileScope = structuredClone(input);
	const firstProfile = brokenProfileScope.addendum.scenarios[0];
	assert.ok(firstProfile);
	firstProfile.runtimeProjectId = "synthetic-shared-global";
	assert.equal(validateRubricV12Relations(brokenProfileScope).kind, "invalid");

	const leakingProfileTask = structuredClone(input);
	const leakingScenario = leakingProfileTask.addendum.scenarios[0];
	assert.ok(leakingScenario);
	leakingScenario.task.message += " " + leakingScenario.goldProfile.canonicalClaim;
	assert.equal(validateRubricV12Relations(leakingProfileTask).kind, "invalid");

	const scoredNotRunFact = structuredClone(input);
	const excludedFact = scoredNotRunFact.memoryGold.atomicFacts.find((fact) => fact.scenarioId === "scenario-049");
	assert.ok(excludedFact);
	excludedFact.metricEligibility.retrievalRecall = "eligible";
	assert.equal(validateRubricV12Relations(scoredNotRunFact).kind, "invalid");

	const answerIncludesNotRun = structuredClone(input);
	const notRunAnswer = answerIncludesNotRun.answerQuality.scenarios.find((scenario) => scenario.scenarioId === "scenario-049");
	assert.ok(notRunAnswer);
	notRunAnswer.excludedMetrics = notRunAnswer.excludedMetrics.filter((metric) => metric !== "plan_completeness");
	assert.equal(validateRubricV12Relations(answerIncludesNotRun).kind, "invalid");

	const brokenScoreDimension = structuredClone(input);
	const planScenario = brokenScoreDimension.answerQuality.scenarios.find((scenario) => scenario.scenarioId === "scenario-014");
	assert.ok(planScenario?.scoreDimensions);
	const planDimension = planScenario.scoreDimensions.find((dimension) => dimension.dimensionId === "plan_completeness");
	assert.ok(planDimension?.elementIds);
	planDimension.elementIds = [...planDimension.elementIds, "missing-required-element"];
	const scoreDimensionResult = validateRubricV12Relations(brokenScoreDimension);
	assert.equal(scoreDimensionResult.kind, "invalid");
	if (scoreDimensionResult.kind === "invalid") {
		assert.ok(scoreDimensionResult.issues.includes("score_dimension_element_unresolved:" + planScenario.evaluationId + ":plan_completeness"));
	}
});

test("custom Validator rejects the seven reviewed Metric Eligibility and Scope mutations", async () => {
	const [memory, answer, addendum, validation] = await Promise.all([
		readJson(memoryRubricUrl), readJson(answerRubricUrl), readJson(addendumUrl), readJson(validationUrl),
	]);
	const sourceIds = new Set((validation.scenarios as JsonRecord[]).flatMap((scenario) =>
		(scenario.evaluationTasks as JsonRecord[]).flatMap((task) => task.sourceIds as string[] ?? [])));
	const baseline = { memoryGold: memory, answerQuality: answer, addendum, sourceIds } as unknown as V12RubricValidationInput;

	const seededCandidateEligible = structuredClone(baseline);
	const seededFact = seededCandidateEligible.memoryGold.atomicFacts.find((fact) => fact.evaluationSource === "seeded_gold_fixture");
	assert.ok(seededFact);
	seededFact.metricEligibility.memoryCaptureCandidate = "eligible";
	const seededResult = validateRubricV12Relations(seededCandidateEligible);
	assert.equal(seededResult.kind, "invalid");
	if (seededResult.kind === "invalid") assert.ok(seededResult.issues.includes("seeded_fixture_metric_eligibility_invalid"));

	const pendingEvidenceEligible = structuredClone(baseline);
	const pendingFact = pendingEvidenceEligible.memoryGold.atomicFacts.find((fact) => fact.reviewStatus === "pending_evidence");
	assert.ok(pendingFact);
	pendingFact.metricEligibility.retrievalRecall = "eligible";
	const pendingResult = validateRubricV12Relations(pendingEvidenceEligible);
	assert.equal(pendingResult.kind, "invalid");
	if (pendingResult.kind === "invalid") assert.ok(pendingResult.issues.includes("pending_evidence_scored:" + pendingFact.factId));

	const unsupportedMemoryEligible = structuredClone(baseline);
	const unsupportedFact = unsupportedMemoryEligible.memoryGold.atomicFacts.find((fact) => fact.scenarioId === "scenario-049");
	assert.ok(unsupportedFact);
	unsupportedFact.metricEligibility.contextInjection = "eligible";
	const unsupportedMemoryResult = validateRubricV12Relations(unsupportedMemoryEligible);
	assert.equal(unsupportedMemoryResult.kind, "invalid");
	if (unsupportedMemoryResult.kind === "invalid") assert.ok(unsupportedMemoryResult.issues.includes("scenario_049_memory_gold_not_fully_excluded"));

	const unsupportedAnswerMetric = structuredClone(baseline);
	const scenario049 = unsupportedAnswerMetric.answerQuality.scenarios.find((scenario) => scenario.scenarioId === "scenario-049");
	assert.ok(scenario049);
	scenario049.excludedMetrics = scenario049.excludedMetrics.filter((metric) => metric !== "plan_completeness");
	const unsupportedAnswerResult = validateRubricV12Relations(unsupportedAnswerMetric);
	assert.equal(unsupportedAnswerResult.kind, "invalid");
	if (unsupportedAnswerResult.kind === "invalid") assert.ok(unsupportedAnswerResult.issues.includes("scenario_049_answer_exclusion_incomplete"));

	const unresolvedMemoryRef = structuredClone(baseline);
	const scenario019 = unresolvedMemoryRef.answerQuality.scenarios.find((scenario) => scenario.scenarioId === "scenario-019");
	assert.ok(scenario019?.requiredFacts[0]?.evidenceRefs[0]);
	scenario019.requiredFacts[0].evidenceRefs[0].refId = "missing-memory-id";
	const memoryRefResult = validateRubricV12Relations(unresolvedMemoryRef);
	assert.equal(memoryRefResult.kind, "invalid");
	if (memoryRefResult.kind === "invalid") assert.ok(memoryRefResult.issues.includes("answer_memory_ref_unresolved:missing-memory-id"));

	const crossPersonaScope = structuredClone(baseline);
	assert.ok(crossPersonaScope.addendum.scenarios[0]);
	crossPersonaScope.addendum.scenarios[0].runtimeProjectId = "synthetic-other-persona";
	const scopeResult = validateRubricV12Relations(crossPersonaScope);
	assert.equal(scopeResult.kind, "invalid");
	if (scopeResult.kind === "invalid") assert.ok(scopeResult.issues.includes("addendum_gold_scope_mapping_invalid:profile-route-001"));

	const brokenLifecycle = structuredClone(baseline);
	const oldPreference = brokenLifecycle.memoryGold.atomicFacts.find((fact) => fact.memoryId === "memory-scenario-034-old");
	assert.ok(oldPreference);
	oldPreference.supersededByFactId = null;
	const lifecycleResult = validateRubricV12Relations(brokenLifecycle);
	assert.equal(lifecycleResult.kind, "invalid");
	if (lifecycleResult.kind === "invalid") assert.ok(lifecycleResult.issues.includes("supersedes_relation_not_bidirectional:scenario-034::memory-scenario-034-current::001"));
});

test("unsupported and seeded Gold are excluded from candidate and answer denominators", async () => {
	const memory = await readJson(memoryRubricUrl);
	const answer = await readJson(answerRubricUrl);
	const facts = memory.atomicFacts as MemoryRubricFactForScoring[];
	const unsupportedFacts = facts.filter((fact) => fact.scenarioId === "scenario-049");
	const seededFacts = facts.filter((fact) => fact.scenarioId.startsWith("profile-route-"));
	assert.equal(unsupportedFacts.length, 3);
	assert.ok(unsupportedFacts.every((fact) => Object.values(fact.metricEligibility).every((status) => status === "excluded_unsupported_not_run")));
	assert.ok(seededFacts.every((fact) => fact.metricEligibility.memoryCaptureCandidate === "excluded_seeded_fixture"));
	assert.equal(eligibleMemoryFactIds(facts, "retrievalRecall").filter((id) => seededFacts.some((fact) => fact.factId === id)).length, 18);
	assert.equal(eligibleMemoryFactIds(facts, "personalizationAccuracy").filter((id) => seededFacts.some((fact) => fact.factId === id)).length, 18);

	const positive = facts.find((fact) => fact.assessmentRole === "positive_gold" && fact.scenarioId !== "scenario-049" &&
		fact.metricEligibility.memoryCaptureCandidate === "eligible");
	const eligibleNegative = facts.find((fact) => fact.assessmentRole === "must_not_store" && fact.scenarioId !== "scenario-049" &&
		fact.metricEligibility.mustNotStoreViolation === "eligible");
	const unsupportedPositive = unsupportedFacts.find((fact) => fact.assessmentRole === "positive_gold");
	const unsupportedNegative = unsupportedFacts.find((fact) => fact.assessmentRole === "must_not_store");
	const seededFixture = seededFacts[0];
	assert.ok(positive && eligibleNegative && unsupportedPositive && unsupportedNegative && seededFixture);
	const candidates: CandidateFactMatch[] = [
		{ candidateId: "candidate-true-positive", scenarioId: positive.scenarioId, matchedFactId: positive.factId },
		{ candidateId: "candidate-not-run-positive", scenarioId: unsupportedPositive.scenarioId, matchedFactId: unsupportedPositive.factId },
		{ candidateId: "candidate-not-run-negative", scenarioId: unsupportedNegative.scenarioId, matchedFactId: unsupportedNegative.factId },
		{ candidateId: "candidate-seeded-fixture", scenarioId: seededFixture.scenarioId, matchedFactId: seededFixture.factId },
		{ candidateId: "candidate-real-violation", scenarioId: eligibleNegative.scenarioId, matchedFactId: eligibleNegative.factId },
	];
	const score = evaluateMemoryCaptureCandidates(facts, candidates);
	assert.deepEqual(score.truePositiveCandidateIds, ["candidate-true-positive"]);
	assert.deepEqual(score.falsePositiveCandidateIds, ["candidate-real-violation"]);
	assert.ok(score.excludedCandidateIds.includes("candidate-not-run-positive"));
	assert.ok(score.excludedCandidateIds.includes("candidate-not-run-negative"));
	assert.ok(score.excludedCandidateIds.includes("candidate-seeded-fixture"));
	assert.ok(score.falseNegativeFactIds.every((factId) => !unsupportedFacts.some((fact) => fact.factId === factId)));
	assert.deepEqual(score.violatingMustNotStoreFactIds, [eligibleNegative.factId]);
	assert.equal(score.mustNotStoreViolationRate.numerator, 1);
	assert.ok(!eligibleMemoryFactIds(facts, "mustNotStoreViolation").some((id) => unsupportedFacts.some((fact) => fact.factId === id)));

	const answerRows = answer.scenarios as Array<{
		scenarioId: string;
		executionEligibility: "eligible" | "unsupported_capability_not_run";
		excludedMetrics: AnswerMetricId[];
	}>;
	const metricIds = (answer.metrics as Array<{ id: AnswerMetricId }>).map(({ id }) => id);
	for (const metric of metricIds) assert.ok(!eligibleAnswerScenarios(answerRows, metric).some(({ scenarioId }) => scenarioId === "scenario-049"));
	assert.deepEqual(eligibleAnswerScenarios(answerRows, "plan_completeness").map(({ scenarioId }) => scenarioId), ["scenario-014"]);
});

test("Addendum L0 and L1 observations stay separate and seeded Project Scope is isolated", async () => {
	const addendum = await readJson(addendumUrl);
	const scenarios = addendum.scenarios as Array<{
		scenarioId: string;
		personaId: string;
		runtimeProjectId: string;
		goldProfile: { memoryId: string; sourceQuote: string; canonicalClaim: string; evidenceRef: string };
		task: { message: string };
		expectedRouterBaseline: { level: string };
		eligibleForProfileRouting: boolean;
	}>;
	const selected = scenarios.slice(8, 10);
	assert.equal(selected.length, 2);
	const memory = new MemoryEngine(":memory:");
	const fixtures = selected.map((scenario, index) => memory.longTerm.add({
		kind: "profile",
		projectId: scenario.runtimeProjectId,
		taskKind: "conversation",
		title: "受控 Profile Fixture",
		content: scenario.goldProfile.canonicalClaim,
		source: "Fake Runtime seeded Gold fixture",
		sourceType: "user",
		sourceRef: scenario.goldProfile.evidenceRef,
		sourceQuote: scenario.goldProfile.sourceQuote,
		sourceRevision: null,
	}, index + 1, "v1.2 seeded fixture"));
	const actualRouterResults = [];
	for (const [index, scenario] of selected.entries()) {
		const actualR0Route = routeMemoryRetrieval("conversation", scenario.task.message, scenario.runtimeProjectId);
		const actualR1Route = applyBenchmarkProfileOnlyL1(actualR0Route, scenario.eligibleForProfileRouting);
		actualRouterResults.push({ scenarioId: scenario.scenarioId, expectedRouterBaseline: scenario.expectedRouterBaseline, actualR0Route, actualR1Route });
		const own = fixtures[index];
		const other = fixtures[1 - index];
		assert.ok(own && other);
		const results = memory.longTerm.retrieve("conversation", scenario.runtimeProjectId, scenario.task.message, {
			memoryScope: actualR1Route.scope,
			candidateLimit: actualR1Route.candidateLimit,
			mmrLambda: actualR1Route.mmrLambda,
			...(actualR1Route.memoryKind === undefined ? {} : { memoryKind: actualR1Route.memoryKind }),
		});
		assert.deepEqual(results.map(({ entry }) => entry.id), [own.id]);
		assert.notEqual(own.id, other.id);
	}
	assert.ok(actualRouterResults.every(({ expectedRouterBaseline, actualR0Route }) => actualR0Route.level === expectedRouterBaseline.level));
	assert.ok(actualRouterResults.every(({ actualR1Route }) => actualR1Route.level === "L1"));
	assert.ok(!Object.keys(scenarios[8]!).includes("actualR0Route"));
	assert.ok(!Object.keys(addendum).includes("actualRouterResults"));
	memory.close();
});
