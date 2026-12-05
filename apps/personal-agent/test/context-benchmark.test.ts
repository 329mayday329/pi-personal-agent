// Verifies the Context Packet benchmark compares structures without model calls.

import assert from "node:assert/strict";
import { test } from "node:test";
import { runContextBenchmark } from "../src/context-benchmark.ts";

test("reports fixed and phase-aware assembly measurements for each workflow phase", () => {
	const report = runContextBenchmark({
		warmupCount: 1,
		sampleCount: 3,
		contextScale: 1,
		budget: { maxInputTokens: 12_000, maxOutputTokens: 2_000, safetyMarginTokens: 1_000 },
	}, new Date("2026-12-05T00:00:00.000Z"));

	assert.equal(report.createdAt, "2026-12-05T00:00:00.000Z");
	assert.equal(report.schemaVersion, 2);
	assert.equal(report.modelCalls, 0);
	assert.equal(report.qualityEvaluation, "labeled_block_relevance");
	assert.equal(report.qualityLimit, "Evaluates selected context blocks only; generated answer quality is not measured.");
	assert.deepEqual(report.scenarios.map(({ strategy, phase }) => `${strategy}:${phase}`), [
		"fixed:planning", "phase_aware:planning",
		"fixed:execution", "phase_aware:execution",
		"fixed:testing", "phase_aware:testing",
		"fixed:review", "phase_aware:review",
		"fixed:final", "phase_aware:final",
	]);

	for (const scenario of report.scenarios) {
		assert.equal(scenario.samples, 3);
		assert.ok(scenario.p50Ms >= 0);
		assert.ok(scenario.p95Ms >= scenario.p50Ms);
		assert.equal(scenario.meetsP95Target, scenario.p95Ms <= scenario.targetP95Ms);
		assert.ok(scenario.meanSelectedTokens <= report.budget.maxInputTokens);
		assert.ok(scenario.meanIncludedBlocks > 0);
		assert.ok(scenario.meanRenderedCharacters > 0);
		assert.ok(scenario.meanContextPrecision >= 0 && scenario.meanContextPrecision <= 1);
		assert.ok(scenario.meanContextRecall >= 0 && scenario.meanContextRecall <= 1);
	}

	for (const phase of ["planning", "execution", "testing", "review", "final"] as const) {
		const fixed = report.scenarios.find((scenario) => scenario.strategy === "fixed" && scenario.phase === phase);
		const phaseAware = report.scenarios.find((scenario) => scenario.strategy === "phase_aware" && scenario.phase === phase);
		assert.ok(fixed);
		assert.ok(phaseAware);
		assert.ok(fixed.meanInputTokens > phaseAware.meanInputTokens);
		assert.ok(phaseAware.meanReusedBlocks >= 3);
	}

	assert.doesNotMatch(JSON.stringify(report), /缓存问题|系统权限与安全约束/);
});

test("scores labeled block relevance without treating it as answer quality", () => {
	const report = runContextBenchmark({
		warmupCount: 0,
		sampleCount: 3,
		contextScale: 1,
		budget: { maxInputTokens: 100_000, maxOutputTokens: 1_000, safetyMarginTokens: 1_000 },
	});

	for (const phase of ["planning", "execution", "testing", "review", "final"] as const) {
		const fixed = report.scenarios.find((scenario) => scenario.strategy === "fixed" && scenario.phase === phase);
		const phaseAware = report.scenarios.find((scenario) => scenario.strategy === "phase_aware" && scenario.phase === phase);
		assert.ok(fixed);
		assert.ok(phaseAware);
		assert.equal(fixed.meanContextRecall, 1);
		assert.equal(phaseAware.meanContextRecall, 1);
		assert.equal(phaseAware.meanContextPrecision, 1);
		assert.ok(fixed.meanContextPrecision < phaseAware.meanContextPrecision);
		assert.ok(fixed.meanIrrelevantBlocks > phaseAware.meanIrrelevantBlocks);
	}
});
