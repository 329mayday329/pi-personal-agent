// Verifies the Context Packet benchmark compares structures without model calls.

import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CONTEXT_COMPRESSION_PROFILES, runContextBenchmark } from "../src/context-benchmark.ts";

test("reports fixed and phase-aware assembly measurements for each workflow phase", () => {
	const report = runContextBenchmark({
		warmupCount: 1,
		sampleCount: 3,
		contextScale: 1,
		budget: { maxInputTokens: 12_000, maxOutputTokens: 2_000, safetyMarginTokens: 1_000 },
		compressionProfiles: DEFAULT_CONTEXT_COMPRESSION_PROFILES,
	}, new Date("2026-12-05T00:00:00.000Z"));

	assert.equal(report.createdAt, "2026-12-05T00:00:00.000Z");
	assert.equal(report.schemaVersion, 3);
	assert.equal(report.modelCalls, 0);
	assert.equal(report.qualityEvaluation, "labeled_block_relevance");
	assert.equal(report.qualityLimit, "Measures block-level relevance, not within-block evidence retention or generated answer quality.");
	assert.deepEqual(report.scenarios.map(({ compressionProfile, strategy, phase }) => `${compressionProfile.id}:${strategy}:${phase}`),
		DEFAULT_CONTEXT_COMPRESSION_PROFILES.flatMap(({ id }) => [
			`${id}:fixed:planning`, `${id}:phase_aware:planning`,
			`${id}:fixed:execution`, `${id}:phase_aware:execution`,
			`${id}:fixed:testing`, `${id}:phase_aware:testing`,
			`${id}:fixed:review`, `${id}:phase_aware:review`,
			`${id}:fixed:final`, `${id}:phase_aware:final`,
		]));

	for (const scenario of report.scenarios) {
		assert.equal(scenario.samples, 3);
		assert.ok(scenario.p50Ms >= 0);
		assert.ok(scenario.p95Ms >= scenario.p50Ms);
		assert.equal(scenario.meetsP95Target, scenario.p95Ms <= scenario.targetP95Ms);
		assert.ok(scenario.meanSelectedTokens <= report.budget.maxInputTokens);
		assert.ok(scenario.meanCompressionOutputTokens <= scenario.meanInputTokens);
		assert.ok(scenario.meanIncludedBlocks > 0);
		assert.ok(scenario.meanRenderedCharacters > 0);
		assert.ok(scenario.meanContextPrecision >= 0 && scenario.meanContextPrecision <= 1);
		assert.ok(scenario.meanContextRecall >= 0 && scenario.meanContextRecall <= 1);
	}

	for (const phase of ["planning", "execution", "testing", "review", "final"] as const) {
		for (const profile of DEFAULT_CONTEXT_COMPRESSION_PROFILES) {
			const fixed = report.scenarios.find((scenario) => scenario.compressionProfile.id === profile.id &&
				scenario.strategy === "fixed" && scenario.phase === phase);
			const phaseAware = report.scenarios.find((scenario) => scenario.compressionProfile.id === profile.id &&
				scenario.strategy === "phase_aware" && scenario.phase === phase);
			assert.ok(fixed);
			assert.ok(phaseAware);
			assert.ok(fixed.meanInputTokens > phaseAware.meanInputTokens);
			assert.ok(phaseAware.meanReusedBlocks >= 3);
		}
	}

	assert.doesNotMatch(JSON.stringify(report), /缓存问题|系统权限与安全约束/);
});

test("scores labeled block relevance without treating it as answer quality", () => {
	const report = runContextBenchmark({
		warmupCount: 0,
		sampleCount: 3,
		contextScale: 1,
		budget: { maxInputTokens: 100_000, maxOutputTokens: 1_000, safetyMarginTokens: 1_000 },
		compressionProfiles: DEFAULT_CONTEXT_COMPRESSION_PROFILES,
	});

	for (const phase of ["planning", "execution", "testing", "review", "final"] as const) {
		for (const profile of DEFAULT_CONTEXT_COMPRESSION_PROFILES) {
			const fixed = report.scenarios.find((scenario) => scenario.compressionProfile.id === profile.id &&
				scenario.strategy === "fixed" && scenario.phase === phase);
			const phaseAware = report.scenarios.find((scenario) => scenario.compressionProfile.id === profile.id &&
				scenario.strategy === "phase_aware" && scenario.phase === phase);
			assert.ok(fixed);
			assert.ok(phaseAware);
			assert.equal(fixed.meanContextRecall, 1);
			assert.equal(phaseAware.meanContextRecall, 1);
			assert.equal(phaseAware.meanContextPrecision, 1);
			assert.ok(fixed.meanContextPrecision < phaseAware.meanContextPrecision);
			assert.ok(fixed.meanIrrelevantBlocks > phaseAware.meanIrrelevantBlocks);
		}
	}
});

test("compares compression thresholds against a budget that triggers different levels", () => {
	const report = runContextBenchmark({
		warmupCount: 0,
		sampleCount: 1,
		contextScale: 1,
		budget: { maxInputTokens: 15_000, maxOutputTokens: 2_000, safetyMarginTokens: 1_000 },
		compressionProfiles: DEFAULT_CONTEXT_COMPRESSION_PROFILES,
	});
	const planning = report.scenarios.filter(({ strategy, phase }) => strategy === "fixed" && phase === "planning");
	const aggressive = planning.find(({ compressionProfile }) => compressionProfile.id === "aggressive");
	const conservative = planning.find(({ compressionProfile }) => compressionProfile.id === "conservative");
	assert.ok(aggressive);
	assert.ok(conservative);
	assert.equal(aggressive.hardCompressionRate, 1);
	assert.equal(conservative.hardCompressionRate, 0);
	assert.ok(aggressive.meanCompressionOutputTokens < conservative.meanCompressionOutputTokens);
});
