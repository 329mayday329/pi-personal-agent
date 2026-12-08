// Fake Pi CLI used to verify the benchmark runtime flags and IPC protocol without a model.

const args = process.argv.slice(2);
const expectedFlags = ["--no-tools", "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files"];
if (expectedFlags.some((flag) => !args.includes(flag)) || !args.includes("--extension")) process.exit(11);

process.stdout.write("fake benchmark reply\n");
process.send({
	kind: "benchmark_tool_telemetry",
	registeredExtensionNames: ["synthetic-user-benchmark-telemetry"],
	registeredToolDefinitions: [],
	registeredToolDefinitionCount: 0,
	modelVisibleToolNames: [],
	modelVisibleToolCount: 0,
	toolExecutionCount: 0,
	structuredToolCallCount: 0,
	invalidStructuredCallCount: 0,
	successfulToolExecutionCount: 0,
});
process.send({
	kind: "benchmark_model_usage",
	provider: "test-provider",
	model: "test-model",
	tokens: 3,
	inputTokens: 2,
	outputTokens: 1,
	costUsd: null,
	billed: false,
});
