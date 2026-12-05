// Validates pinned Context experiment datasets at the API boundary.

import assert from "node:assert/strict";
import { test } from "node:test";
import { contextExperimentOf } from "../src/java-context-experiment.ts";

const REVISION = "a".repeat(40);

test("accepts up to 30 unique pinned repository tasks", () => {
	const input = contextExperimentOf({
		projectId: "fixture",
		revision: REVISION,
		provider: "mock",
		model: "fixture-v1",
		tasks: tasks(30, "java"),
	});

	assert.equal(input?.tasks.length, 30);
	assert.equal(input?.repetitions, 1);
	assert.equal(contextExperimentOf({
		projectId: "fixture",
		revision: REVISION,
		provider: "mock",
		model: "fixture-v1",
		tasks: tasks(31, "java"),
	}), undefined);
});

test("limits repetitions and keeps repository policy runs single-pass", () => {
	const input = {
		projectId: "fixture",
		revision: REVISION,
		provider: "mock",
		model: "fixture-v1",
		tasks: tasks(3, "java"),
	};

	assert.equal(contextExperimentOf({ ...input, repetitions: 6 }), undefined);
	assert.equal(contextExperimentOf({ ...input, repetitions: 2, tasks: tasks(3, "repository") }, "repo-research"), undefined);
});

function tasks(count: number, sourceKind: "java" | "repository") {
	const path = sourceKind === "java" ? "src/Config.java" : "src/config.ts";
	return Array.from({ length: count }, (_, index) => ({
		id: `case-${index}`,
		message: `核对配置项 ${index}`,
		sources: [path],
		expected: [{ answerText: `配置 ${index}`, path, line: index + 1, sourceText: `setting${index}` }],
	}));
}
