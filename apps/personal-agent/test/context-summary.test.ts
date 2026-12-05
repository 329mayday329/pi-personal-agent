// Verifies structured run summaries retain required fields and deduplicate references.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createContextSummary } from "../src/context-summary.ts";

test("preserves recovery fields and deduplicates evidence and action references", () => {
	const summary = createContextSummary({
		taskGoal: "修复计数缺陷",
		phase: "review",
		completedSteps: [{
			taskId: "run-test",
			role: "test",
			status: "completed",
			outcome: "passed",
			objective: "运行回归测试",
			verified: true,
			summary: "定向测试通过",
			evidenceReferences: ["test:abc", "test:abc"],
		}],
		verifiedFindings: ["测试通过", "测试通过"],
		evidenceReferences: ["workspace:123", "workspace:123"],
		unresolvedIssues: ["review pending"],
		nextActions: ["review change"],
		importantConstraints: ["测试须通过审批"],
		workspaceRevision: "123",
		taskRevision: 4,
	});

	assert.equal(summary.taskGoal, "修复计数缺陷");
	assert.equal(summary.phase, "review");
	assert.deepEqual(summary.completedSteps[0]?.evidenceReferences, ["test:abc"]);
	assert.deepEqual(summary.verifiedFindings, ["测试通过"]);
	assert.deepEqual(summary.evidenceReferences, ["workspace:123"]);
	assert.deepEqual(summary.unresolvedIssues, ["review pending"]);
	assert.deepEqual(summary.nextActions, ["review change"]);
	assert.deepEqual(summary.importantConstraints, ["测试须通过审批"]);
	assert.equal(summary.workspaceRevision, "123");
	assert.equal(summary.taskRevision, 4);
});
