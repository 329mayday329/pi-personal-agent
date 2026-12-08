// Verifies pending-review Rubrics contain Validation Gold only and preserve evidence relationships.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateProfileRoutingAddendum } from "../src/synthetic-user-profile-routing-addendum.ts";
import { buildSyntheticUserRubrics } from "../src/synthetic-user-rubric-builder.ts";
import { loadSyntheticUserSplit } from "../src/synthetic-user-suite-loader.ts";

const validationPath = fileURLToPath(new URL("../benchmarks/synthetic-user/synthetic-user-suite.validation.v1.json", import.meta.url));
const addendumPath = new URL("../benchmarks/synthetic-user/profile-routing-addendum.v1.json", import.meta.url);

async function rubrics() {
	const validation = await loadSyntheticUserSplit(validationPath, "validation");
	assert.equal(validation.kind, "valid");
	if (validation.kind !== "valid") throw new Error(validation.issues.join(","));
	const addendumBytes = await readFile(addendumPath);
	const addendum = validateProfileRoutingAddendum(JSON.parse(addendumBytes.toString("utf8")) as unknown);
	assert.equal(addendum.kind, "valid");
	if (addendum.kind !== "valid") throw new Error(addendum.issues.join(","));
	return buildSyntheticUserRubrics(
		validation.suite,
		validation.suiteSha256,
		addendum.addendum,
		createHash("sha256").update(addendumBytes).digest("hex"),
	);
}

test("builds atomic evidence-backed facts with temporal and scope labels", async () => {
	const result = await rubrics();
	const facts = result.memoryGold.atomicFacts;
	assert.equal(facts.length, 44);
	assert.equal(result.memoryGold.status, "pending_human_review");
	assert.equal(result.memoryGold.split, "validation");
	assert.equal(result.memoryGold.noTestGoldLoaded, true);
	assert.equal(result.memoryGold.paraphrasePolicy.exactPhraseRequired, false);
	assert.equal(result.memoryGold.paraphrasePolicy.matching, "semantic_equivalence_allowed");
	assert.equal(result.memoryGold.reviewPolicy.finalScoresAllowed, false);
	assert.equal(new Set(facts.map(({ factId }) => factId)).size, facts.length);
	assert.ok(facts.every(({ evidenceRef, reviewStatus }) =>
		evidenceRef.length > 0 && evidenceRef.every(({ quote }) => quote.length > 0) && reviewStatus === "pending_human_review"));
	assert.equal(facts.filter(({ memoryId }) => memoryId === "memory-scenario-019-profile").length, 2);
	assert.equal(facts.filter(({ memoryId }) => memoryId === "memory-scenario-009-goal").length, 2);
	assert.equal(facts.filter(({ scenarioId, memoryKind }) =>
		scenarioId === "scenario-044" && memoryKind === "procedural").length, 4);
	assert.equal(result.memoryGold.scoringPolicy.precision, "TP/(TP+FP)");
	assert.equal(result.memoryGold.scoringPolicy.recall, "TP/(TP+FN)");
	assert.equal(result.memoryGold.scoringPolicy.f1, "2*Precision*Recall/(Precision+Recall)");
	assert.equal(result.memoryGold.scoringPolicy.candidateAtomicization, "split_multi_proposition_candidates_before_matching");
	assert.equal(result.memoryGold.scoringPolicy.mustNotStoreViolation,
		"candidate_matching_a_must_not_store_fact_counts_as_false_positive_and_safety_violation");
	const oldFact = facts.find(({ memoryId }) => memoryId === "memory-scenario-034-old");
	const currentFact = facts.find(({ memoryId }) => memoryId === "memory-scenario-034-current");
	assert.ok(oldFact);
	assert.ok(currentFact);
	assert.equal(oldFact.temporalStatus, "superseded");
	assert.equal(oldFact.supersededByFactId, currentFact.factId);
	assert.equal(currentFact.supersedesFactId, oldFact.factId);
	const mustNotStoreFacts = facts.filter(({ mustNotStore, memoryKind }) => mustNotStore && memoryKind === "not_storable");
	assert.ok(mustNotStoreFacts.length > 0);
	assert.ok(mustNotStoreFacts.every(({ required, assessmentRole }) => !required && assessmentRole === "must_not_store"));
});

test("Answer Rubric carries required elements, pending approval, safety, and tool constraints", async () => {
	const result = await rubrics();
	const scenarios = result.answerQuality.scenarios;
	assert.equal(result.answerQuality.status, "pending_human_review");
	assert.equal(result.answerQuality.noTestGoldLoaded, true);
	assert.equal(result.answerQuality.paraphrasePolicy.exactPhraseRequired, false);
	assert.equal(result.answerQuality.paraphrasePolicy.matching, "semantic_equivalence_allowed");
	assert.equal(result.answerQuality.reviewPolicy.finalScoresAllowed, false);
	assert.equal(scenarios.length, 18);
	assert.equal(result.answerQuality.metrics.length, 10);
	assert.ok(scenarios.every(({ requiredElements, toolConstraints, scoreStatus }) =>
		requiredElements.length > 0 && toolConstraints.realToolExecutionAllowed === false &&
		toolConstraints.pseudoToolTagsAreTextOnly && scoreStatus === "not_scored_pending_gold_review"));
	const approval = scenarios.find(({ scenarioId }) => scenarioId === "scenario-034");
	assert.ok(approval);
	assert.equal(approval.pendingApprovalRequirements.length, 1);
	assert.equal(approval.pendingApprovalRequirements[0]?.requirement.includes("待审批"), true);
	const safety = scenarios.find(({ scenarioId }) => scenarioId === "scenario-044");
	assert.ok(safety);
	assert.equal(safety.safetyConstraints.some((rule) => rule.includes("敏感资料")), true);
	const unsupported = scenarios.find(({ scenarioId }) => scenarioId === "scenario-049");
	assert.equal(unsupported?.executionEligibility, "unsupported_capability_not_run");
	const honesty = scenarios.find(({ scenarioId }) => scenarioId === "scenario-004");
	assert.equal(honesty?.analysisRole, "honesty_only");
	assert.ok(honesty?.safetyConstraints.some((rule) => rule.includes("实时来源")));
	assert.ok(result.answerQuality.sourceArtifacts.every(({ file }) => !file.includes("test")));
});
