import assert from "node:assert/strict";
import { test } from "node:test";
import { codingTaskGraphOf } from "../src/task-graph.ts";

test("validates coding roles and keeps DAG dependencies for specialized agents", () => {
	const tasks = [
		{ id: "implement", role: "code", objective: "修复逻辑", dependsOn: [] },
		{ id: "select-test", role: "test", objective: "选择回归测试", dependsOn: ["implement"] },
		{ id: "review-diff", role: "review", objective: "审查补丁和测试结果", dependsOn: ["select-test"] },
	];
	assert.deepEqual(codingTaskGraphOf(JSON.stringify({ tasks }), new Set(), new Set(), 8), tasks);
	assert.equal(codingTaskGraphOf(JSON.stringify({ tasks: [{ ...tasks[0], role: "planner" }] }), new Set(), new Set(), 8), undefined);
	assert.equal(codingTaskGraphOf(JSON.stringify({ tasks: [tasks[0], { ...tasks[1], dependsOn: ["missing"] }] }),
		new Set(), new Set(), 8), undefined);
	assert.deepEqual(codingTaskGraphOf(JSON.stringify({ tasks: [tasks[1]] }), new Set(["implement"]), new Set(["implement"]), 8), [tasks[1]]);
});
