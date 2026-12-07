// Verifies model and tool execution metrics are grouped by project, category, and difficulty.

import assert from "node:assert/strict";
import { test } from "node:test";
import { runAgentTaskBenchmark, selectAgentTaskCases } from "../src/agent-task-execution.ts";
import type { AgentTaskBenchmarkCase, AgentTaskBenchmarkSuite } from "../src/agent-task-evaluator.ts";
import type { EvaluationRuntime } from "../src/pi-runtime.ts";
import { REPO_SEARCH } from "../src/runtime-tools.ts";

const cases: AgentTaskBenchmarkCase[] = [
	benchmarkCase("shortlink-task", "shortlink-main", "a".repeat(40), "single-file-analysis", "basic"),
	benchmarkCase("aftersale-task", "aftersale-flow-agent", "b".repeat(40), "architecture-analysis", "advanced"),
];
const suite: AgentTaskBenchmarkSuite = {
	id: "execution-summary-test",
	version: "1.0.0",
	origin: "repository_snapshot",
	description: "Execution aggregation fixture",
	cases,
};
const snapshots = cases.map((benchmark) => ({
	projectId: benchmark.projectId,
	snapshot: { revision: benchmark.revision, files: new Map([["src/config.ts", "cacheTtlSeconds = 60;"]]) },
}));

test("aggregates execution cost, latency, and tools for each task grouping", async () => {
	const run: EvaluationRuntime = async (_model, _message, _context, onUsage, tools) => {
		assert.ok(tools);
		assert.ok(tools.names.includes(REPO_SEARCH));
		const result = await tools.invoke(REPO_SEARCH, { query: "cacheTtlSeconds" });
		assert.equal(result.isError, undefined);
		onUsage({ tokens: 10, costUsd: 0.01, costSource: "provider" });
		return "Cache TTL is 60 seconds [src/config.ts:1].";
	};
	const report = await runAgentTaskBenchmark(suite,
		{ provider: "mock", model: "fixture", split: "test", repetitions: 1 }, snapshots, run);

	assert.equal(report.summary.attempts, 2);
	assert.equal(report.summary.completed, 2);
	assert.equal(report.summary.totalTokens, 20);
	assert.equal(report.summary.totalCostUsd, 0.02);
	assert.equal(report.summary.toolCalls, 2);
	assert.equal(report.summary.toolFailures, 0);
	assert.equal(report.metadata.maxToolCalls, null);
	assert.equal(report.summary.toolBudgetRejections, 0);
	assert.equal(report.summary.byProject["shortlink-main"]?.totalTokens, 10);
	assert.equal(report.summary.byProject["aftersale-flow-agent"]?.toolCalls, 1);
	assert.equal(report.summary.byCategory["single-file-analysis"]?.completed, 1);
	assert.equal(report.summary.byCategory["architecture-analysis"]?.totalCostUsd, 0.01);
	assert.equal(report.summary.byDifficulty.basic?.attempts, 1);
	assert.equal(report.summary.byDifficulty.advanced?.totalTokens, 10);
});

test("applies the same finite tool-call budget to every baseline attempt", async () => {
	let rejected = 0;
	const run: EvaluationRuntime = async (_model, _message, _context, _onUsage, tools) => {
		assert.ok(tools);
		for (let call = 0; call < 3; call++) {
			const result = await tools.invoke(REPO_SEARCH, { query: "cacheTtlSeconds" });
			if (result.isError === true) rejected++;
		}
		return "Cache TTL is 60 seconds [src/config.ts:1].";
	};
	const singleCaseSuite: AgentTaskBenchmarkSuite = { ...suite, cases: [cases[0]!] };
	const report = await runAgentTaskBenchmark(singleCaseSuite,
		{ provider: "mock", model: "fixture", split: "test", repetitions: 1, maxToolCalls: 1 }, [snapshots[0]!], run);

	assert.equal(rejected, 2);
	assert.equal(report.summary.toolCalls, 3);
	assert.equal(report.summary.toolFailures, 2);
	assert.equal(report.metadata.maxToolCalls, 1);
	assert.equal(report.attempts[0]?.toolBudgetRejections, 2);
	assert.equal(report.summary.toolBudgetRejections, 2);
});

test("stops after the first failure and marks remaining repetitions not run", async () => {
	let modelCalls = 0;
	const run: EvaluationRuntime = async () => {
		modelCalls++;
		throw new Error("evaluation_tool_ipc_failed");
	};
	const report = await runAgentTaskBenchmark(suite,
		{ provider: "mock", model: "fixture", split: "test", repetitions: 2, stopOnFailure: true }, snapshots, run);

	assert.equal(modelCalls, 1);
	assert.equal(report.metadata.stopOnFailure, true);
	assert.deepEqual(report.attempts.map(({ repetition, status, errorCode }) => ({ repetition, status, errorCode })), [
		{ repetition: 1, status: "failed", errorCode: "evaluation_tool_ipc_failed" },
		{ repetition: 1, status: "not_run", errorCode: "stopped_after_failure" },
		{ repetition: 2, status: "not_run", errorCode: "stopped_after_failure" },
		{ repetition: 2, status: "not_run", errorCode: "stopped_after_failure" },
	]);
	assert.equal(report.summary.attempts, 1);
	assert.equal(report.summary.failed, 1);
	assert.equal(report.summary.notRun, 3);
	assert.equal(report.trials.length, 2);
	assert.equal(report.trials[1]?.evaluation.summary.notRun, 2);
});

test("selects every prompt in a task family and scores only those selected cases", async () => {
	const familySuite = familySuiteFixture();
	const selected = selectAgentTaskCases(familySuite, "test", "matched-family");
	assert.deepEqual(selected.map(({ id }) => id), [
		"shortlink-family-01", "shortlink-family-02", "aftersale-family-01", "aftersale-family-02",
	]);
	let modelCalls = 0;
	const run: EvaluationRuntime = async () => {
		modelCalls++;
		return "Cache TTL is 60 seconds [src/config.ts:1].";
	};
	const report = await runAgentTaskBenchmark(familySuite,
		{ provider: "mock", model: "fixture", split: "test", repetitions: 1, taskFamilyId: "matched-family" }, snapshots, run);

	assert.equal(modelCalls, 4);
	assert.equal(report.metadata.taskFamilyId, "matched-family");
	assert.deepEqual(report.metadata.caseIds, selected.map(({ id }) => id));
	assert.equal(report.trials[0]?.evaluation.summary.cases, 4);
	assert.equal(report.trials[0]?.evaluation.summary.notRun, 0);
});

test("rejects unknown or cross-split task families before model calls", async () => {
	let modelCalls = 0;
	const run: EvaluationRuntime = async () => {
		modelCalls++;
		return "unused";
	};
	await assert.rejects(() => runAgentTaskBenchmark(suite,
		{ provider: "mock", model: "fixture", split: "test", repetitions: 1, taskFamilyId: "unknown-family" }, snapshots, run),
	/task_family_not_found/);
	const crossSplitSuite = familySuiteFixture();
	const familyCase = crossSplitSuite.cases[0]!;
	const otherSplitCase = { ...familyCase, id: "shortlink-family-validation", split: "validation" as const };
	const invalidSplitSuite: AgentTaskBenchmarkSuite = { ...crossSplitSuite, cases: [...crossSplitSuite.cases, otherSplitCase] };
	assert.throws(() => selectAgentTaskCases(invalidSplitSuite, "test", "matched-family"), /task_family_crosses_split/);
	assert.equal(modelCalls, 0);
});

function familySuiteFixture(): AgentTaskBenchmarkSuite {
	const familyCases = [
		{ ...cases[0]!, id: "shortlink-family-01", taskFamilyId: "matched-family" },
		{ ...cases[0]!, id: "shortlink-family-02", taskFamilyId: "matched-family" },
		{ ...cases[1]!, id: "aftersale-family-01", taskFamilyId: "matched-family" },
		{ ...cases[1]!, id: "aftersale-family-02", taskFamilyId: "matched-family" },
	];
	return { ...suite, cases: [...familyCases, ...cases] };
}

function benchmarkCase(
	id: string,
	projectId: string,
	revision: string,
	category: AgentTaskBenchmarkCase["category"],
	difficulty: AgentTaskBenchmarkCase["difficulty"],
): AgentTaskBenchmarkCase {
	return {
		id,
		projectId,
		taskKind: "repo-research",
		category,
		difficulty,
		split: "test",
		revision,
		prompt: "Read the cache TTL",
		constraints: ["Cite the source"],
		expectedFacts: [{
			id: `${id}-fact`,
			acceptedPhrases: ["cache TTL is 60 seconds"],
			evidence: [{ path: "src/config.ts", line: 1, sourceText: "cacheTtlSeconds = 60" }],
		}],
		requiredElements: [{ id: `${id}-requirement`, acceptedPhrases: ["60 seconds"] }],
		successThreshold: 80,
	};
}
