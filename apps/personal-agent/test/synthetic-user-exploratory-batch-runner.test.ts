// Verifies exploratory preflight isolation and Draft-only scoring policy without model calls.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	assertTrainResultFreezeable, loadSyntheticUserExploratoryPreflight,
} from "../src/synthetic-user-exploratory-batch-runner.ts";

test("Train exploratory preflight loads all 30 frozen scenarios, including labeled unsupported cases", async () => {
	const preflight = await loadSyntheticUserExploratoryPreflight("train");
	assert.equal(preflight.dataset?.scenarioCount, 30);
	assert.equal(preflight.dataset?.supportedCount, 27);
	assert.equal(preflight.dataset?.unsupportedCount, 3);
	assert.equal(preflight.testSplitLoaded, false);
	assert.equal(preflight.finalScoresAllowed, false);
	assert.equal(preflight.rubrics.memoryGold.reviewStatus, "pending_human_review");
	assert.equal(preflight.rubrics.answerQuality.reviewStatus, "pending_human_review");
});

test("Validation exploratory preflight stays separate from the Profile Routing Addendum", async () => {
	const preflight = await loadSyntheticUserExploratoryPreflight("validation");
	assert.equal(preflight.dataset?.scenarioCount, 10);
	assert.equal(preflight.dataset?.supportedCount, 9);
	assert.equal(preflight.dataset?.unsupportedCount, 1);
	assert.equal(preflight.testSplitLoaded, false);
	assert.equal(preflight.finalScoresAllowed, false);
});

test("Validation freeze requires a completed full Train run and leaves Test untouched", () => {
	const trainResult = {
		phase: "synthetic-user-phase2.3-exploratory-batch",
		status: "exploratory_machine_evaluation",
		finalScoresAllowed: false,
		preflight: {
			scope: "train",
			testSplitLoaded: false,
			dataset: {
				sha256: "366fa48c73ef282118fefcefd07223b68fbfb5c0a34b6bece0ba6428d1ad0662",
				scenarioCount: 30,
			},
		},
		run: { runId: "train-run-1" },
		counts: { scenarios: 30 },
	};
	assert.equal(assertTrainResultFreezeable(trainResult), "train-run-1");
	assert.throws(() => assertTrainResultFreezeable({ ...trainResult, counts: { scenarios: 29 } }), /not_freezable/);
});
