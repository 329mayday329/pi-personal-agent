// Verifies source-backed Addendum profiles and actual R0/R1 route changes.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { applyProfileRoutingTreatment, validateProfileRoutingAddendum } from "../src/synthetic-user-profile-routing-addendum.ts";
import { routeMemoryRetrieval } from "../src/retrieval-router.ts";

const addendumPath = new URL("../benchmarks/synthetic-user/profile-routing-addendum.v1.json", import.meta.url);

async function fixture(): Promise<Record<string, unknown>> {
	return JSON.parse(await readFile(addendumPath, "utf8")) as Record<string, unknown>;
}

test("validates eight independent Validation profiles against the production Router", async () => {
	const result = validateProfileRoutingAddendum(await fixture());
	assert.equal(result.kind, "valid", result.kind === "invalid" ? result.issues.join(",") : "");
	if (result.kind !== "valid") return;
	assert.equal(result.addendum.reviewStatus, "pending_human_review");
	assert.equal(result.addendum.scenarios.length, 8);
	assert.equal(result.pairs.length, 8);
	assert.equal(result.pairs.filter(({ treatmentChanged }) => treatmentChanged).length, 8);
	for (const pair of result.pairs) {
		assert.equal(pair.r0Route.level, "L0");
		assert.equal(pair.r1Route.level, "L1");
		assert.equal(pair.r1Route.memoryKind, "profile");
		assert.equal(pair.profileMemoryId.startsWith("addendum-memory-"), true);
	}
	assert.ok(result.addendum.scenarios.every(({ profileUseRationale, expectedProfileApplication }) =>
		profileUseRationale.length > 0 && expectedProfileApplication.length > 0));
	assert.deepEqual(result.addendum.legacyScenarioDispositions.map(({ scenarioId }) => scenarioId).sort(), [
		"scenario-004", "scenario-009", "scenario-014", "scenario-019", "scenario-024",
		"scenario-029", "scenario-034", "scenario-039", "scenario-044",
	].sort());
	const scenario004 = result.addendum.legacyScenarioDispositions.find(({ scenarioId }) => scenarioId === "scenario-004");
	assert.ok(scenario004?.correction.includes("诚实"));
	const scenario009 = result.addendum.legacyScenarioDispositions.find(({ scenarioId }) => scenarioId === "scenario-009");
	assert.ok(scenario009?.mainAnalysis.includes("episodic_recall"));
	assert.ok(scenario009?.mainAnalysis.includes("tool_execution"));
});

test("manifest fingerprints the Addendum and records only route counts", async () => {
	const source = await readFile(addendumPath, "utf8");
	const manifest = JSON.parse(await readFile(
		new URL("../benchmarks/synthetic-user/profile-routing-addendum-manifest.v1.json", import.meta.url), "utf8",
	)) as Record<string, unknown>;
	assert.equal(manifest.sha256, createHash("sha256").update(source, "utf8").digest("hex"));
	assert.equal(manifest.scenarioCount, 8);
	assert.equal(manifest.eligibleProfileScenarioCount, 8);
	assert.equal(manifest.productionRouterL0Count, 8);
	assert.equal(manifest.treatmentChangedPairCount, 8);
	assert.equal(manifest.reviewStatus, "pending_human_review");
});

test("Addendum Gold claims do not duplicate Validation facts", async () => {
	const addendum = validateProfileRoutingAddendum(await fixture());
	assert.equal(addendum.kind, "valid");
	if (addendum.kind !== "valid") return;
	const suite = JSON.parse(await readFile(
		new URL("../benchmarks/synthetic-user/synthetic-user-suite.validation.v1.json", import.meta.url), "utf8",
	)) as { scenarios: { underlyingFacts: string[]; goldMemories: { content: string }[] }[] };
	const existingFacts = new Set(suite.scenarios.flatMap((scenario) => [
		...scenario.underlyingFacts,
		...scenario.goldMemories.map(({ content }) => content),
	]).map((fact) => fact.normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase()));
	for (const scenario of addendum.addendum.scenarios) {
		const claim = scenario.goldProfile.canonicalClaim.normalize("NFKC").replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
		assert.equal(existingFacts.has(claim), false, scenario.scenarioId);
	}
});

test("rejects task wording that leaks its Gold Profile", async () => {
	const value = await fixture();
	const scenarios = value.scenarios as Record<string, unknown>[];
	const firstTask = scenarios[0]!.task as Record<string, unknown>;
	firstTask.message = firstTask.message + "先用一句话概括";
	const result = validateProfileRoutingAddendum(value);
	assert.equal(result.kind, "invalid");
	if (result.kind === "invalid") assert.ok(result.issues.includes("addendum_scenario_invalid:0"));
});

test("rejects incomplete legacy dispositions and duplicate task families", async () => {
	const missingDisposition = await fixture();
	(missingDisposition.legacyScenarioDispositions as unknown[]).pop();
	const missingResult = validateProfileRoutingAddendum(missingDisposition);
	assert.equal(missingResult.kind, "invalid");
	if (missingResult.kind === "invalid") assert.ok(missingResult.issues.includes("legacy_disposition_coverage_invalid"));

	const duplicateFamily = await fixture();
	const scenarios = duplicateFamily.scenarios as Record<string, unknown>[];
	scenarios[1]!.taskFamilyId = scenarios[0]!.taskFamilyId;
	const duplicateResult = validateProfileRoutingAddendum(duplicateFamily);
	assert.equal(duplicateResult.kind, "invalid");
	if (duplicateResult.kind === "invalid") assert.ok(duplicateResult.issues.includes("addendum_taskFamilyId_duplicate"));
});

test("R1 changes only eligible L0 routes and leaves the production route unchanged", async () => {
	const result = validateProfileRoutingAddendum(await fixture());
	assert.equal(result.kind, "valid");
	if (result.kind !== "valid") return;
	const scenario = result.addendum.scenarios[0]!;
	const baseline = routeMemoryRetrieval("conversation", scenario.task.message, scenario.personaId);
	assert.equal(applyProfileRoutingTreatment(baseline, scenario).level, "L1");
	const alreadyRouted = routeMemoryRetrieval("conversation", "按我的偏好处理这件事", scenario.personaId);
	assert.equal(applyProfileRoutingTreatment(alreadyRouted, scenario), alreadyRouted);
	assert.equal(routeMemoryRetrieval("conversation", scenario.task.message, scenario.personaId).level, "L0");
});
