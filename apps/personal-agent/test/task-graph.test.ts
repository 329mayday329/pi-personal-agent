import assert from "node:assert/strict";
import { test } from "node:test";
import { taskGraphOf } from "../src/task-graph.ts";

test("rejects cycles, missing dependencies, repeated IDs and plans beyond the budget", () => {
	const a = { id: "a", objective: "locate entry", dependsOn: ["b"] };
	const b = { id: "b", objective: "review evidence", dependsOn: ["a"] };
	const graph = (tasks: unknown[], completed: string[] = [], executed: string[] = [], budget = 8) =>
		taskGraphOf(JSON.stringify({ tasks }), new Set(completed), new Set(executed), budget);
	assert.equal(graph([a, b]), undefined);
	assert.equal(graph([a]), undefined);
	assert.equal(graph([a], ["b"], ["a", "b"]), undefined);
	assert.equal(graph([a, { ...b, dependsOn: [] }], [], [], 1), undefined);
	assert.deepEqual(graph([a], ["b"], ["b"]), [a]);
});
