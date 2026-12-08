// Verifies isolated accounting for the frozen legacy Pilot and Phase 2.3 artifacts.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { accountSyntheticUserArtifact } from "../src/synthetic-user-accounting.ts";

async function artifact(name: string) {
	const bytes = await readFile(new URL(`../benchmarks/synthetic-user/${name}`, import.meta.url));
	return accountSyntheticUserArtifact(JSON.parse(bytes.toString("utf8")) as unknown, name,
		createHash("sha256").update(bytes).digest("hex"));
}

test("legacy Pilot counts run rows, normal workflows, profile pairs, and usage events separately", async () => {
	const result = await artifact("local-model-validation-results.v1.json");
	assert.equal(result.artifactFamily, "legacy-pilot-v1");
	assert.deepEqual(result.counts, {
		scenarioCount: 9, captureTurnCount: null, ordinaryWorkflowRunCount: 27, comparisonRunCount: 4,
		runRecordCount: 31, retrievalComparisonSummaryCount: 4, modelCallRecordCount: 31,
		modelCallCount: 52, providerUsageEventCount: 52,
	});
	assert.equal(result.stages[0]?.providerUsageEventCount, 52);
	assert.equal(result.tokens.input, 21371);
	assert.equal(result.tokens.output, 18447);
	assert.equal(result.tokens.total, 69241);
	assert.equal(result.tokens.usageBreakdownStatus, "usage_breakdown_unresolved");
	assert.equal(result.traceAudit.duplicateStableCallKeyCount, null);
	assert.deepEqual(result.supplementalAggregates[0], {
		stage: "memory_capture", usageEventCount: 9, inputTokens: 8452, outputTokens: 4120,
		totalTokens: 12572, includedInPrimaryUsageTotals: false,
	});
	assert.equal(result.cost.availability, "unavailable");
	assert.deepEqual(result.workflowStatusDistribution, [{ status: "completed", count: 31 }]);
	assert.deepEqual(result.comparisonStatusDistribution, [{ status: "completed", count: 4 }]);
});

test("Phase 2.3 accounts only top-level calls and verifies nested workflow associations", async () => {
	const result = await artifact("phase2.3-validation-results.v1.json");
	assert.equal(result.artifactFamily, "phase2.3-validation-v1");
	assert.equal(result.counts.scenarioCount, 9);
	assert.equal(result.counts.captureTurnCount, 28);
	assert.equal(result.counts.ordinaryWorkflowRunCount, 27);
	assert.equal(result.counts.comparisonRunCount, 14);
	assert.equal(result.counts.runRecordCount, 41);
	assert.equal(result.counts.modelCallCount, 95);
	assert.equal(result.counts.providerUsageEventCount, 95);
	assert.deepEqual(result.stages.map(({ stage, modelCallCount }) => [stage, modelCallCount]), [
		["claim_support_review", 26], ["memory_capture", 28], ["workflow", 41],
	]);
	assert.deepEqual(result.tokens, {
		input: 73285, output: 37264, total: 114372, totalMinusInputOutput: 3823,
		usageBreakdownStatus: "usage_breakdown_unresolved",
	});
	assert.deepEqual(result.traceAudit, {
		traceIdCount: 69, reusedTraceIdGroupCount: 13, rowsInReusedTraceIdGroups: 39,
		excessRowsFromTraceReuse: 26, stableCallKeyStrategy: "traceId+stage+startedAt",
		duplicateStableCallKeyCount: 0, nestedWorkflowCallMatchCount: 41,
	});
	assert.equal(result.failedWorkflowRunCount, 0);
	assert.equal(result.failedComparisonRunCount, 0);
	assert.equal(result.failedModelCallRecordCount, 0);
	assert.equal(result.timeoutWorkflowRunCount, 0);
	assert.equal(result.timeoutComparisonRunCount, 0);
	assert.equal(result.timeoutModelCallRecordCount, 0);
	assert.equal(result.missingUsageCallCount, 0);
	assert.equal(result.cost.availability, "unavailable");
});

test("duplicate stable call keys stop Phase 2.3 accounting instead of merging records", async () => {
	const bytes = await readFile(new URL("../benchmarks/synthetic-user/phase2.3-validation-results.v1.json", import.meta.url));
	const value = JSON.parse(bytes.toString("utf8")) as {
		modelCalls: { traceId: string; stage: string; startedAt: string }[];
	};
	value.modelCalls[1]!.traceId = value.modelCalls[0]!.traceId;
	value.modelCalls[1]!.stage = value.modelCalls[0]!.stage;
	value.modelCalls[1]!.startedAt = value.modelCalls[0]!.startedAt;
	assert.throws(() => accountSyntheticUserArtifact(value, "duplicate.json", "test"),
		/synthetic_user_accounting_stable_call_key_conflict/u);
});
