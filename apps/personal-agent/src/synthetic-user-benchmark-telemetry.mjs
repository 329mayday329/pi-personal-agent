// Reports benchmark tool inventory and execution counts without registering tools.

export const EXTENSION_NAME = "synthetic-user-benchmark-telemetry";

export function installBenchmarkTelemetry(pi, send) {
	let registeredToolDefinitions = [];
	let modelVisibleToolNames = [];
	let toolExecutionCount = 0;
	let structuredToolCallCount = 0;
	let invalidStructuredCallCount = 0;
	let successfulToolExecutionCount = 0;

	pi.on("before_agent_start", () => {
		registeredToolDefinitions = pi.getAllTools().map(({ name }) => name);
		modelVisibleToolNames = pi.getActiveTools();
	});
	pi.on("tool_call", ({ toolName, parentToolCallId }) => {
		if (parentToolCallId === undefined) return;
		structuredToolCallCount++;
		if (!modelVisibleToolNames.includes(toolName)) invalidStructuredCallCount++;
	});
	pi.on("tool_execution_start", () => {
		toolExecutionCount++;
	});
	pi.on("tool_execution_end", ({ isError }) => {
		if (!isError) successfulToolExecutionCount++;
	});
	pi.on("message_end", ({ message }) => {
		if (message.role !== "assistant") return;
		if (message.stopReason === "error") {
			send({
				kind: "benchmark_model_error",
				provider: message.provider,
				model: message.model,
				// Pi's agent contract requires errorMessage when stopReason is "error".
				message: message.errorMessage,
			});
			return;
		}
		for (const block of message.content) {
			if (block.type !== "toolCall") continue;
			structuredToolCallCount++;
			if (!modelVisibleToolNames.includes(block.name)) invalidStructuredCallCount++;
		}
		const { totalTokens, cost } = message.usage;
		send({
			kind: "benchmark_model_usage",
			provider: message.provider,
			model: message.model,
			tokens: totalTokens,
			inputTokens: message.usage.input,
			outputTokens: message.usage.output,
			costUsd: cost.total,
			billed: cost.totalFromProvider === true,
		});
	});
	pi.on("agent_end", () => {
		send({
			kind: "benchmark_tool_telemetry",
			registeredExtensionNames: [EXTENSION_NAME],
			registeredToolDefinitions,
			registeredToolDefinitionCount: registeredToolDefinitions.length,
			modelVisibleToolNames,
			modelVisibleToolCount: modelVisibleToolNames.length,
			toolExecutionCount,
			structuredToolCallCount,
			invalidStructuredCallCount,
			successfulToolExecutionCount,
		});
	});
}

export default function registerBenchmarkTelemetry(pi) {
	installBenchmarkTelemetry(pi, (message) => process.send(message));
}
