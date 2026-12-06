// Verifies objective and human-reviewed task scores stay separate in reports.

import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateAgentTask, type AgentTaskBenchmarkCase, type AgentTaskBenchmarkSuite } from "../src/agent-task-evaluator.ts";
import { evaluateAgentTaskSuite, type AgentTaskAnswerArtifact } from "../src/agent-task-suite-runner.ts";

const revision = "a".repeat(40);
const benchmark: AgentTaskBenchmarkCase = {
	id: "cache-ttl",
	projectId: "shortlink-main",
	taskKind: "repo-research",
	category: "single-file-analysis",
	difficulty: "basic",
	split: "test",
	revision,
	prompt: "What is the cache TTL?",
	constraints: ["Cite the source"],
	expectedFacts: [{
		id: "cache-ttl-value",
		acceptedPhrases: ["cache TTL is 60 seconds"],
		evidence: [{ path: "src/cache.ts", line: 1, sourceText: "ttlSeconds = 60" }],
	}],
	requiredElements: [{ id: "ttl-value", acceptedPhrases: ["60 seconds"] }],
	successThreshold: 85,
};
const suite: AgentTaskBenchmarkSuite = {
	id: "agent-task-report-test",
	version: "1.0.0",
	origin: "repository_snapshot",
	description: "Objective score fixture",
	cases: [benchmark],
};
const snapshots = [{ projectId: benchmark.projectId, snapshot: {
	revision,
	files: new Map([["src/cache.ts", "const ttlSeconds = 60;"]]),
} }];
const answer = "The cache TTL is 60 seconds [src/cache.ts:1].";

test("reports objective scores without manual review and stratifies results", () => {
	const artifact: AgentTaskAnswerArtifact = {
		suiteId: suite.id,
		suiteVersion: suite.version,
		split: "test",
		runId: "objective-score-test",
		provider: "manual",
		model: "fixture",
		profileVersion: null,
		answers: [{ caseId: benchmark.id, answer }],
	};
	const report = evaluateAgentTaskSuite(suite, artifact, snapshots);
	const evaluation = report.results[0]?.evaluation;
	assert.ok(evaluation?.kind === "awaiting_review");
	assert.equal(evaluation.metrics.objectiveScore, 100);
	assert.equal(evaluation.metrics.objectiveSuccess, true);
	assert.equal(evaluation.metrics.taskSuccess, null);
	assert.equal(report.summary.objectiveSuccessRate, 100);
	assert.equal(report.summary.meanObjectiveScore, 100);
	assert.equal(report.summary.taskSuccessRate, null);
	assert.equal(report.summary.byProject[benchmark.projectId]?.validCases, 1);
	assert.equal(report.summary.byCategory[benchmark.category]?.meanObjectiveScore, 100);
	assert.equal(report.summary.byDifficulty[benchmark.difficulty]?.objectiveSuccessRate, 100);
});

test("requires human scores for task success and still rejects fabricated objective evidence", () => {
	const reviewed: AgentTaskAnswerArtifact = {
		suiteId: suite.id,
		suiteVersion: suite.version,
		split: "test",
		runId: "reviewed-score-test",
		provider: "manual",
		model: "fixture",
		profileVersion: null,
		answers: [{ caseId: benchmark.id, answer, humanScores: { reasoningQuality: 0, instructionFollowing: 0 } }],
	};
	const reviewedReport = evaluateAgentTaskSuite(suite, reviewed, snapshots);
	const reviewedEvaluation = reviewedReport.results[0]?.evaluation;
	assert.ok(reviewedEvaluation?.kind === "complete");
	assert.equal(reviewedEvaluation.metrics.objectiveSuccess, true);
	assert.equal(reviewedEvaluation.metrics.totalScore, 80);
	assert.equal(reviewedEvaluation.metrics.taskSuccess, false);
	assert.equal(reviewedReport.summary.taskSuccessRate, 0);
	assert.equal(reviewedReport.summary.meanTaskScore, 80);

	const lowThreshold = { ...benchmark, successThreshold: 50 };
	const fabricated = evaluateAgentTask(lowThreshold,
		"The cache TTL is 60 seconds [src/missing.ts:1].", snapshots[0]!.snapshot);
	assert.ok(fabricated.kind === "awaiting_review");
	assert.ok(fabricated.metrics.objectiveScore > lowThreshold.successThreshold);
	assert.equal(fabricated.metrics.objectiveSuccess, false);
});
