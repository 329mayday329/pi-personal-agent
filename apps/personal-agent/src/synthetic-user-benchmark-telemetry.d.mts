// Declares the process-boundary contract of the Synthetic User Benchmark telemetry extension.

export type BenchmarkTelemetryMessage =
	| {
		kind: "benchmark_model_error";
		provider: string;
		model: string;
		message: string;
	}
	| {
		kind: "benchmark_model_usage";
		provider: string;
		model: string;
		tokens: number;
		inputTokens: number;
		outputTokens: number;
		costUsd: number | null;
		billed: boolean;
	}
	| {
		kind: "benchmark_tool_telemetry";
		registeredExtensionNames: string[];
		registeredToolDefinitions: string[];
		registeredToolDefinitionCount: number;
		modelVisibleToolNames: string[];
		modelVisibleToolCount: number;
		toolExecutionCount: number;
		structuredToolCallCount: number;
		invalidStructuredCallCount: number;
		successfulToolExecutionCount: number;
	};

export type BenchmarkTelemetryPi = {
	on(event: string, handler: (payload: never) => void): void;
	getAllTools(): readonly { name: string }[];
	getActiveTools(): string[];
};

/** Installs event observers without registering tools. */
export function installBenchmarkTelemetry(
	pi: BenchmarkTelemetryPi,
	send: (message: BenchmarkTelemetryMessage) => void,
): void;

/** Registers the telemetry observers for a Pi child process. */
export default function registerBenchmarkTelemetry(pi: BenchmarkTelemetryPi): void;
