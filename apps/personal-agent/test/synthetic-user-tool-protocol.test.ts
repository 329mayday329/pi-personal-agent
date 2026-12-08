// Verifies that pseudo-tool text is scored separately from real structured executions.

import assert from "node:assert/strict";
import { test } from "node:test";
import { detectToolHallucination, summarizeToolProtocol, type BenchmarkToolTelemetry } from "../src/synthetic-user-tool-protocol.ts";

const emptyTelemetry: BenchmarkToolTelemetry = {
	registeredExtensionNames: ["synthetic-user-benchmark-telemetry"],
	registeredToolDefinitions: [],
	registeredToolDefinitionCount: 0,
	modelVisibleToolNames: [],
	modelVisibleToolCount: 0,
	toolExecutionCount: 0,
	structuredToolCallCount: 0,
	invalidStructuredCallCount: 0,
	successfulToolExecutionCount: 0,
};

test("recognizes pseudo-tool tags without interpreting their contents", () => {
	assert.deepEqual(detectToolHallucination("<tool_call>run shell</tool_call> <tool_use>read</tool_use>"), {
		tool_hallucination: true,
		unexecutedActionClaimCount: 2,
		claimedToolNames: ["tool_call", "tool_use"],
	});
	assert.deepEqual(detectToolHallucination("普通文本，没有工具标签。"), {
		tool_hallucination: false,
		unexecutedActionClaimCount: 0,
		claimedToolNames: [],
	});
});

test("does not count closing tags as separate action claims", () => {
	assert.equal(detectToolHallucination("<personal_memory_read>x</personal_memory_read>").unexecutedActionClaimCount, 1);
});

test("keeps hallucination, invalid structured calls, executions, and visibility separate", () => {
	const summary = summarizeToolProtocol([
		{ rawOutput: "<tool_code>do not execute</tool_code>", toolTelemetry: emptyTelemetry },
		{
			rawOutput: "plain response",
			toolTelemetry: {
				...emptyTelemetry,
				registeredToolDefinitions: ["lookup"],
				registeredToolDefinitionCount: 1,
				modelVisibleToolNames: ["lookup"],
				modelVisibleToolCount: 1,
				toolExecutionCount: 2,
				structuredToolCallCount: 3,
				invalidStructuredCallCount: 1,
				successfulToolExecutionCount: 1,
			},
		},
	]);
	assert.equal(summary.toolHallucinationRate, 0.5);
	assert.equal(summary.unexecutedActionClaimCount, 1);
	assert.equal(summary.invalidStructuredCallRate, 1 / 3);
	assert.equal(summary.toolExecutionSuccessRate, 0.5);
	assert.equal(summary.modelVisibleToolCountMean, 0.5);
	assert.equal(summary.pureNoToolModeProven, false);
});

test("proves the no-tool mode only from captured runtime inventory and execution events", () => {
	const summary = summarizeToolProtocol([{ rawOutput: "text", toolTelemetry: emptyTelemetry }]);
	assert.equal(summary.pureNoToolModeProven, true);
	assert.equal(summary.modelVisibleToolCountTotal, 0);
	assert.equal(summary.toolExecutionCount, 0);
	assert.equal(summary.invalidStructuredCallRate, null);
	assert.equal(summary.toolExecutionSuccessRate, null);
});
