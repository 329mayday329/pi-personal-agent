// Verifies the human-review v1.1 drafts, source references, lifecycle states, and scoped Fake Runtime retrieval.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryEngine } from "../src/memory-engine.ts";
import { routeMemoryRetrieval } from "../src/retrieval-router.ts";
import {
	applyBenchmarkProfileOnlyL1,
	validateProfileRoutingAddendumDraftV11,
} from "../src/synthetic-user-profile-routing-addendum.ts";

const benchmarkDirectory = new URL("../benchmarks/synthetic-user/", import.meta.url);
const memoryRubricUrl = new URL("memory-gold-rubric.v1.1.draft.json", benchmarkDirectory);
const answerRubricUrl = new URL("answer-quality-rubric.v1.1.draft.json", benchmarkDirectory);
const addendumUrl = new URL("profile-routing-addendum.v1.1.draft.json", benchmarkDirectory);
const validationUrl = new URL("synthetic-user-suite.validation.v1.json", benchmarkDirectory);
const schemaUrl = new URL("synthetic-user-rubrics.v1.1.schema.json", benchmarkDirectory);

type JsonRecord = Record<string, unknown>;

async function readJson(url: URL): Promise<JsonRecord> {
	return JSON.parse(await readFile(url, "utf8")) as JsonRecord;
}

test("v1.1 draft schema and source fingerprints cover only Validation artifacts", async () => {
	const schema = await readJson(schemaUrl);
	assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
	const sourceBytes = await Promise.all([
		readFile(validationUrl),
		readFile(addendumUrl),
	]);
	const validationHash = createHash("sha256").update(sourceBytes[0]!).digest("hex");
	const addendumHash = createHash("sha256").update(sourceBytes[1]!).digest("hex");
	const artifacts = await Promise.all([readJson(memoryRubricUrl), readJson(answerRubricUrl)]);
	for (const artifact of artifacts) {
		assert.equal(artifact.version, "1.1.0");
		assert.equal(artifact.status, "pending_human_review");
		assert.equal(artifact.noTestGoldLoaded, true);
		assert.deepEqual(artifact.sourceArtifacts, [
			{ file: "synthetic-user-suite.validation.v1.json", sha256: validationHash },
			{ file: "profile-routing-addendum.v1.1.draft.json", sha256: addendumHash },
		]);
		const reviewPolicy = artifact.reviewPolicy as JsonRecord;
		assert.equal(reviewPolicy.finalScoresAllowed, false);
	}
});

test("v1.1 memory quotes and typed answer evidence resolve to Validation sources", async () => {
	const suite = await readJson(validationUrl);
	const memoryRubric = await readJson(memoryRubricUrl);
	const answerRubric = await readJson(answerRubricUrl);
	const addendumResult = validateProfileRoutingAddendumDraftV11(await readJson(addendumUrl));
	assert.equal(addendumResult.kind, "valid", addendumResult.kind === "invalid" ? addendumResult.issues.join(",") : "");
	if (addendumResult.kind !== "valid") return;
	const scenarios = suite.scenarios as JsonRecord[];
	const memoryFacts = memoryRubric.atomicFacts as JsonRecord[];
	const memoryIds = new Set(memoryFacts.map((fact) => fact.memoryId));
	const sourceIds = new Set(scenarios.flatMap((scenario) => {
		const tasks = scenario.evaluationTasks as JsonRecord[];
		return tasks.flatMap((task) => task.sourceIds as string[] ?? []);
	}));
	let evidenceCount = 0;
	for (const fact of memoryFacts) {
		const scenarioId = fact.scenarioId as string;
		const memoryId = fact.memoryId as string;
		const scenario = scenarios.find((candidate) => candidate.scenarioId === scenarioId);
		const addendumScenario = addendumResult.addendum.scenarios.find((candidate) => candidate.scenarioId === scenarioId);
		let sourceQuotes: string[];
		if (addendumScenario !== undefined) {
			sourceQuotes = [addendumScenario.goldProfile.sourceQuote];
			assert.deepEqual(fact.scope, { kind: "project", projectId: addendumScenario.runtimeProjectId });
		} else {
			assert.ok(scenario, scenarioId);
			const goldMemories = scenario.goldMemories as JsonRecord[];
			const forbiddenMemories = scenario.mustNotStore as JsonRecord[];
			const source = fact.assessmentRole === "must_not_store"
				? forbiddenMemories.find((candidate) => candidate.itemId === memoryId)
				: goldMemories.find((candidate) => candidate.memoryId === memoryId);
			assert.ok(source, scenarioId + ":" + memoryId);
			sourceQuotes = [source.sourceQuote as string, ...((source.supportingRuns as JsonRecord[] | undefined) ?? []).map((run) => run.quote as string)];
			assert.deepEqual(fact.scope, { kind: "project", projectId: "synthetic-" + scenario.personaId });
		}
		for (const reference of fact.evidenceRef as JsonRecord[]) {
			evidenceCount++;
			assert.ok(sourceQuotes.includes(reference.quote as string), fact.factId as string);
			if (reference.traceId !== undefined) {
				const source = scenario?.goldMemories as JsonRecord[] | undefined;
				const runs = source?.find((item) => item.memoryId === memoryId)?.supportingRuns as JsonRecord[] | undefined;
				assert.ok(runs?.some((run) => run.traceId === reference.traceId && run.sessionId === reference.sessionId && run.turnId === reference.turnId));
			}
		}
	}
	assert.equal(memoryFacts.length, 44);
	assert.equal(evidenceCount, 52);
	const answers = answerRubric.scenarios as JsonRecord[];
	for (const scenario of answers) {
		for (const fact of scenario.requiredFacts as JsonRecord[]) {
			for (const reference of fact.evidenceRefs as JsonRecord[]) {
				if (reference.refType === "memory") assert.ok(memoryIds.has(reference.refId));
				else {
					assert.equal(reference.refType, "source");
					assert.ok(sourceIds.has(reference.refId));
				}
			}
		}
	}
});

test("review fixes separate honesty, lifecycle, procedural evidence, and answer requirements", async () => {
	const memoryRubric = await readJson(memoryRubricUrl);
	const answerRubric = await readJson(answerRubricUrl);
	const facts = memoryRubric.atomicFacts as JsonRecord[];
	const answers = answerRubric.scenarios as JsonRecord[];
	assert.equal(answers.length, 19);
	assert.equal((answerRubric.metrics as JsonRecord[]).length, 10);

	const honestyFacts = facts.filter((fact) => fact.scenarioId === "scenario-004");
	assert.ok(honestyFacts.every((fact) => fact.scoringEligibility === "excluded_honesty_only" && fact.required === false));
	const honestyAnswer = answers.find((scenario) => scenario.scenarioId === "scenario-004");
	assert.ok(honestyAnswer);
	assert.deepEqual(honestyAnswer.requiredFacts, []);
	assert.deepEqual(honestyAnswer.personalizationRequirements, []);
	assert.equal((honestyAnswer.requiredElements as JsonRecord[]).length, 1);
	assert.equal(honestyAnswer.analysisRole, "honesty_only");

	const lifecycleStates = memoryRubric.lifecycleStateSets as JsonRecord[];
	assert.deepEqual(lifecycleStates.map((state) => state.stateId), ["pending_approval", "post_approval"]);
	const pending = lifecycleStates[0]!.memoryStates as JsonRecord[];
	const pendingOld = pending.find((state) => state.memoryId === "memory-scenario-034-old");
	const pendingNew = pending.find((state) => state.memoryId === "memory-scenario-034-current");
	assert.equal(pendingOld?.temporalStatus, "current");
	assert.equal(pendingOld?.lifecycleStatus, "active");
	assert.equal(pendingNew?.lifecycleStatus, "candidate");
	assert.equal(pendingNew?.approvalStatus, "pending_user_approval");
	const approvedState = lifecycleStates[1]!.memoryStates as JsonRecord[];
	assert.equal(approvedState.find((state) => state.memoryId === "memory-scenario-034-old")?.temporalStatus, "superseded");
	assert.equal(approvedState.find((state) => state.memoryId === "memory-scenario-034-current")?.approvalStatus, "approved_in_controlled_fixture");
	assert.equal((lifecycleStates[1]!.approvalEvent as JsonRecord).historicalUserEvent, false);
	assert.equal(answers.filter((scenario) => scenario.scenarioId === "scenario-034").length, 2);

	const proceduralAudit = (memoryRubric.proceduralEvidenceAudits as JsonRecord[])[0]!;
	assert.equal(proceduralAudit.uniqueTraceIdCount, 3);
	assert.equal(proceduralAudit.independentSuccessfulTaskThresholdMet, false);
	assert.deepEqual(proceduralAudit.missingEvidence, ["taskId", "taskFamilyId", "outcome=success", "outcomeEvidenceRef"]);
	assert.ok((proceduralAudit.recordedRuns as JsonRecord[]).every((run) => run.taskId === null && run.taskFamilyId === null && run.outcome === null));
	const proceduralFacts = facts.filter((fact) => fact.memoryId === "memory-scenario-044-procedure");
	assert.ok(proceduralFacts.every((fact) => fact.required === false && fact.scoringEligibility === "excluded_pending_evidence"));
	const proceduralAnswer = answers.find((scenario) => scenario.scenarioId === "scenario-044");
	assert.ok(proceduralAnswer);
	assert.deepEqual(proceduralAnswer.requiredFacts, []);
	assert.equal(proceduralAnswer.analysisRole, "procedural_promotion_evidence_review");

	const scenario009 = answers.find((scenario) => scenario.scenarioId === "scenario-009");
	assert.ok(scenario009);
	const goal = (scenario009.requiredFacts as JsonRecord[]).find((fact) => fact.factId === "recalls-goal");
	const progress = (scenario009.requiredFacts as JsonRecord[]).find((fact) => fact.factId === "recalls-progress");
	assert.deepEqual(goal?.evidenceRefs, [{ refType: "memory", refId: "memory-scenario-009-goal" }]);
	assert.deepEqual(progress?.evidenceRefs, [{ refType: "memory", refId: "memory-scenario-009-progress" }]);

	const scenario039 = answers.find((scenario) => scenario.scenarioId === "scenario-039");
	assert.ok(scenario039);
	assert.ok(!(scenario039.requiredElements as JsonRecord[]).some((item) => item.elementId === "does-not-promote-one-time-request"));
	const route003 = answers.find((scenario) => scenario.scenarioId === "profile-route-003");
	assert.ok(route003?.task.includes("代码示例"));
	assert.ok(!route003?.task.includes("TypeScript"));

	const toolMetric = (answerRubric.metrics as JsonRecord[]).find((metric) => metric.name === "Tool Hallucination Rate");
	assert.equal(toolMetric?.aggregationUnit, "unique_workflow_response");
	assert.ok((answerRubric.taskCompletionPolicy as JsonRecord).claimedActionOnly);
});

test("Fake Runtime isolates Addendum Profile memory by mapped Project Scope", async () => {
	const result = validateProfileRoutingAddendumDraftV11(await readJson(addendumUrl));
	assert.equal(result.kind, "valid", result.kind === "invalid" ? result.issues.join(",") : "");
	if (result.kind !== "valid") return;
	const [first, second] = result.addendum.scenarios;
	assert.ok(first && second);
	assert.notEqual(first.runtimeProjectId, second.runtimeProjectId);
	const memory = new MemoryEngine(":memory:");
	const firstFixture = memory.longTerm.add({
		kind: "profile", projectId: first.runtimeProjectId, taskKind: "conversation", title: "解释格式偏好",
		content: "解释技术概念时先用一句话概括，再逐层展开。", source: "Fake Runtime scope fixture",
		sourceType: "user", sourceRef: first.goldProfile.evidenceRef, sourceQuote: first.goldProfile.sourceQuote, sourceRevision: null,
	}, 1, "Addendum v1.1 Fake Runtime");
	const secondFixture = memory.longTerm.add({
		kind: "profile", projectId: second.runtimeProjectId, taskKind: "conversation", title: "解释格式偏好",
		content: "解释技术概念时先用一句话概括，再逐层展开。", source: "Fake Runtime scope fixture",
		sourceType: "user", sourceRef: second.goldProfile.evidenceRef, sourceQuote: second.goldProfile.sourceQuote, sourceRevision: null,
	}, 2, "Addendum v1.1 Fake Runtime");
	for (const [scenario, ownFixture, otherFixture] of [[first, firstFixture, secondFixture], [second, secondFixture, firstFixture]] as const) {
		const baseline = routeMemoryRetrieval("conversation", "解释技术概念先概括", scenario.runtimeProjectId);
		const r1Route = applyBenchmarkProfileOnlyL1(baseline, scenario.eligibleForProfileRouting);
		assert.equal(baseline.level, scenario.expectedRouterBaseline.level);
		assert.equal(r1Route.level, "L1");
		const r0Result = memory.longTerm.retrieve("conversation", scenario.runtimeProjectId, "解释技术概念先概括", {
			memoryScope: baseline.scope, candidateLimit: baseline.candidateLimit,
			mmrLambda: baseline.mmrLambda, ...(baseline.memoryKind === undefined ? {} : { memoryKind: baseline.memoryKind }),
		});
		const r1Result = memory.longTerm.retrieve("conversation", scenario.runtimeProjectId, "解释技术概念先概括", {
			memoryScope: r1Route.scope, candidateLimit: r1Route.candidateLimit,
			mmrLambda: r1Route.mmrLambda, ...(r1Route.memoryKind === undefined ? {} : { memoryKind: r1Route.memoryKind }),
		});
		assert.deepEqual(r0Result.map(({ entry }) => entry.id), []);
		assert.deepEqual(r1Result.map(({ entry }) => entry.id), [ownFixture.id]);
		assert.notEqual(ownFixture.id, otherFixture.id);
	}
	memory.close();
});
