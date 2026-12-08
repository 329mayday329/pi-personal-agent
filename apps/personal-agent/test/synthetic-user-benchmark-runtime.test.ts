// Verifies the isolated no-tool runtime and telemetry extension with a fake Pi process.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createPiSyntheticUserBenchmarkRuntime } from "../src/synthetic-user-benchmark-runtime.ts";
import { installBenchmarkTelemetry } from "../src/synthetic-user-benchmark-telemetry.mjs";

test("fake Pi runtime sends only the explicit telemetry extension and exposes zero tools", async () => {
	const runtime = createPiSyntheticUserBenchmarkRuntime(
		fileURLToPath(new URL("./fixtures/synthetic-user-benchmark-pi.mjs", import.meta.url)),
		process.cwd(),
	);
	const usages: { tokens: number }[] = [];
	const result = await runtime({ provider: "test-provider", model: "test-model" }, "<tool_call>do not run</tool_call>", "context", (usage) => usages.push(usage));
	assert.equal(result.reply, "fake benchmark reply\n");
	assert.deepEqual(result.toolTelemetry.registeredExtensionNames, ["synthetic-user-benchmark-telemetry"]);
	assert.deepEqual(result.toolTelemetry.registeredToolDefinitions, []);
	assert.equal(result.toolTelemetry.registeredToolDefinitionCount, 0);
	assert.deepEqual(result.toolTelemetry.modelVisibleToolNames, []);
	assert.equal(result.toolTelemetry.modelVisibleToolCount, 0);
	assert.equal(result.toolTelemetry.toolExecutionCount, 0);
	assert.equal(usages.length, 1);
});

test("telemetry extension registers no tools and reports actual inventory and execution events", () => {
	const handlers = new Map<string, (event: never) => void>();
	const sent: Record<string, unknown>[] = [];
	let toolRegistrationCount = 0;
	const pi = {
		on(event: string, handler: (event: never) => void) { handlers.set(event, handler); },
		registerTool() { toolRegistrationCount++; },
		getAllTools() { return [{ name: "fixture" }]; },
		getActiveTools() { return ["fixture"]; },
	};
	installBenchmarkTelemetry(pi, (message: Record<string, unknown>) => sent.push(message));
	assert.equal(toolRegistrationCount, 0);
	handlers.get("before_agent_start")!({} as never);
	handlers.get("message_end")!({
		message: {
			role: "assistant",
			content: [{ type: "toolCall", name: "unknown" }],
			usage: { totalTokens: 1, input: 1, output: 0, cost: { total: 0, totalFromProvider: false } },
			provider: "fixture",
			model: "fixture",
		},
	} as never);
	handlers.get("tool_call")!({ toolName: "unknown-nested", parentToolCallId: "parent" } as never);
	handlers.get("tool_execution_start")!({} as never);
	handlers.get("tool_execution_end")!({ isError: false } as never);
	handlers.get("agent_end")!({} as never);
	assert.deepEqual(sent.at(-1), {
		kind: "benchmark_tool_telemetry",
		registeredExtensionNames: ["synthetic-user-benchmark-telemetry"],
		registeredToolDefinitions: ["fixture"],
		registeredToolDefinitionCount: 1,
		modelVisibleToolNames: ["fixture"],
		modelVisibleToolCount: 1,
		toolExecutionCount: 1,
		structuredToolCallCount: 2,
		invalidStructuredCallCount: 2,
		successfulToolExecutionCount: 1,
	});
});
