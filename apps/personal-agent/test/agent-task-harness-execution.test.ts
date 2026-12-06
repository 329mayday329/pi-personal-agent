// Verifies H0–H5 share the read-only task while production arms run through createWorkflow.

import assert from "node:assert/strict";
import { test } from "node:test";
import { agentTaskHarnessArms, runAgentTaskHarnessBenchmark } from "../src/agent-task-harness-execution.ts";
import type { AgentTaskBenchmarkCase, AgentTaskBenchmarkSuite } from "../src/agent-task-evaluator.ts";
import type { MemoryDraft } from "../src/long-term-memory.ts";
import type { EvaluationRuntime } from "../src/pi-runtime.ts";
import { REPO_READ, REPO_SEARCH } from "../src/runtime-tools.ts";

const benchmark = benchmarkCase();
const secondBenchmark: AgentTaskBenchmarkCase = { ...benchmark, id: "harness-cache-ttl-second", prompt: "Verify the cache TTL from its source." };
const suite: AgentTaskBenchmarkSuite = {
	id: "harness-integration-test",
	version: "1.0.0",
	origin: "repository_snapshot",
	description: "Isolated workflow integration fixture",
	cases: [benchmark, secondBenchmark],
};
const snapshots = [{
	projectId: benchmark.projectId,
	snapshot: { revision: benchmark.revision, files: new Map([["src/config.ts", "export const cacheTtlSeconds = 60;"]]) },
}];
const memoryFixtures: MemoryDraft[] = [{
	kind: "semantic",
	projectId: benchmark.projectId,
	taskKind: "repo-research",
	title: "cacheTtlSeconds project fact",
	content: "The cacheTtlSeconds value is 60 seconds.",
	source: "evaluation fixture",
	sourceType: "source",
	sourceRef: "src/config.ts",
	sourceQuote: "cacheTtlSeconds = 60",
	sourceRevision: benchmark.revision,
}];

test("runs H0 through H5 with isolated production workflow state and locked read-only tools", async () => {
	const runtimeContexts: string[] = [];
	const delegateRoles: string[] = [];
	const runtime: EvaluationRuntime = async (_model, message, context, onUsage, tools) => {
		runtimeContexts.push(context);
		if (context.includes("生成本轮只读仓库分析所需的任务图")) {
			delegateRoles.push("planner");
			onUsage({ tokens: 10, costUsd: 0.01, costSource: "provider" });
			return '{"tasks":[{"id":"read-cache","objective":"Read cache TTL","dependsOn":[]}]}';
		}
		if (context.includes("使用 JSON {\"kind\":\"verified\"")) {
			delegateRoles.push("subagent");
			assert.ok(tools?.names.includes(REPO_READ));
			const result = await tools.invoke(REPO_READ, { path: "src/config.ts", startLine: 1, endLine: 1 });
			assert.equal(result.isError, undefined);
			onUsage({ tokens: 10, costUsd: 0.01, costSource: "provider" });
			return '{"kind":"verified","summary":"Cache TTL is 60 seconds","evidence":[{"path":"src/config.ts","line":1,"quote":"cacheTtlSeconds = 60"}]}';
		}
		if (context.includes("只返回 {\"kind\":\"accepted\"}")) {
			delegateRoles.push("reviewer");
			onUsage({ tokens: 10, costUsd: 0.01, costSource: "provider" });
			return '{"kind":"accepted"}';
		}
		if (tools?.names.includes(REPO_SEARCH)) {
			const result = await tools.invoke(REPO_SEARCH, { query: "cacheTtlSeconds" });
			assert.equal(result.isError, undefined);
		}
		onUsage({ tokens: 10, costUsd: 0.01, costSource: "provider" });
		return "Cache TTL is 60 seconds [src/config.ts:1].";
	};
	const report = await runAgentTaskHarnessBenchmark(
		suite,
		{ provider: "mock", model: "fixture", split: "test", repetitions: 1 },
		snapshots,
		runtime,
		memoryFixtures,
		{ interaction: { format: "sections" } },
	);

	assert.deepEqual(report.metadata.arms.map(({ id }) => id), ["H0", "H1", "H2", "H3", "H4", "H5"]);
	assert.deepEqual(report.metadata.fixedToolPermissions, [REPO_SEARCH, REPO_READ]);
	assert.equal(report.metadata.fixedMaxToolCalls, 24);
	assert.deepEqual(report.metadata.sourceRevisions, [{ projectId: benchmark.projectId, revision: benchmark.revision }]);
	assert.equal(report.attempts.length, 12);
	assert.equal(report.trials.length, 6);
	assert.equal(report.summaryByArm.H0.completed, 2);
	assert.equal(report.summaryByArm.H1.completed, 2);
	assert.equal(report.summaryByArm.H1.totalTokens, 20);
	assert.equal(report.summaryByArm.H2.totalCostUsd, 0.02);
	assert.equal(report.trials.find(({ armId }) => armId === "H5")?.evaluation.summary.objectiveSuccessRate, 100);
	assert.equal(runtimeContexts[2]?.includes("cacheTtlSeconds project fact"), false);
	assert.equal(runtimeContexts[4]?.includes("cacheTtlSeconds project fact"), true);
	assert.ok(runtimeContexts.some((context) => context.includes("使用带标题的节组织回答。")));
	assert.ok(delegateRoles.includes("planner"));
	assert.ok(delegateRoles.includes("subagent"));
	assert.ok(delegateRoles.includes("reviewer"));
});

test("keeps tool permissions and parallelism bounded across H1–H5", () => {
	const arms = agentTaskHarnessArms({
		toolRouting: { allowedTools: ["shell"], maxCalls: 1 }, workflow: { execution: "parallel", maxParallel: 12 },
	});
	for (const [index, arm] of arms.entries()) {
		assert.deepEqual(arm.profile.toolRouting?.allowedTools, [REPO_SEARCH, REPO_READ]);
		assert.equal(arm.profile.toolRouting?.maxCalls, 24);
		assert.equal(arm.profile.workflow?.maxParallel, index === 4 ? 4 : 1);
	}
	assert.equal(arms[4]?.profile.toolRouting?.preferredTools, undefined);
});

function benchmarkCase(): AgentTaskBenchmarkCase {
	return {
		id: "harness-cache-ttl",
		projectId: "fixture-project",
		taskKind: "repo-research",
		category: "single-file-analysis",
		difficulty: "basic",
		split: "test",
		revision: "a".repeat(40),
		prompt: "What is cacheTtlSeconds?",
		constraints: ["Cite the source line."],
		expectedFacts: [{
			id: "cache-ttl",
			acceptedPhrases: ["Cache TTL is 60 seconds"],
			evidence: [{ path: "src/config.ts", line: 1, sourceText: "cacheTtlSeconds = 60" }],
		}],
		requiredElements: [{ id: "ttl-value", acceptedPhrases: ["60 seconds"] }],
		successThreshold: 80,
	};
}
