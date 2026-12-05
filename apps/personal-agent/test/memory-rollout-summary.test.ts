// Verifies that rollout summaries retain execution shape without copying task content.

import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryRolloutSummaryOf } from "../src/memory-rollout-summary.ts";
import type { TaskRun } from "../src/run-trace.ts";

test("summarizes retrieval, tools, planning, and quality outcomes", () => {
	const run: TaskRun = {
		repository: null,
		steps: [
			{
				id: 1, dependsOn: [], elapsedMs: 0, kind: "context", memories: [], preferences: [],
				retrieval: {
					level: "L1", reason: "task_default", scope: "project", candidateLimit: 10, mmrLambda: 0.5,
					disposition: "cache_miss", selectedCount: 1,
				},
			},
			{ id: 2, dependsOn: [1], elapsedMs: 0, kind: "plan", revision: 1, cause: "initial",
				tasks: [{ id: "inspect-cache", dependsOn: [] }] },
			{ id: 3, dependsOn: [2], elapsedMs: 0, kind: "delegate", revision: 1, taskId: "inspect-cache" },
			{ id: 4, dependsOn: [3], elapsedMs: 10, kind: "finding", revision: 1, taskId: "inspect-cache",
				outcome: "verified", evidenceCount: 1 },
			{ id: 5, dependsOn: [4], elapsedMs: 2, kind: "tool",
				action: { name: "read", pathHash: "digest", startLine: 1, endLine: 2 },
				observation: { kind: "returned", lines: 2, chars: 20 }, result: "completed" },
			{ id: 6, dependsOn: [4, 5], elapsedMs: 1, kind: "quality", outcome: "accepted" },
		],
	};

	assert.deepEqual(memoryRolloutSummaryOf("repo-research", "completed", 120, [1, 2], run), {
		taskKind: "repo-research",
		outcome: "completed",
		elapsedMs: 120,
		profileVersions: [1, 2],
		retrieval: { level: "L1", reason: "task_default", scope: "project", disposition: "cache_miss", selectedCount: 1 },
		tools: [{ name: "read", outcome: "completed" }],
		planning: {
			plans: [{ revision: 1, cause: "initial", taskCount: 1 }],
			delegatedTaskCount: 1,
			findings: { verified: 1, blocked: 0, unverified: 0 },
			qualityOutcomes: ["accepted"],
		},
	});
});
