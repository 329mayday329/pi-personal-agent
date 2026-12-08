// Runs a Synthetic User Benchmark turn with a telemetry-only extension and no tools.

import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { ModelUsage } from "./runtime-tools.ts";
import type { EvaluationModel } from "./pi-runtime.ts";
import type { BenchmarkToolTelemetry } from "./synthetic-user-tool-protocol.ts";

const TELEMETRY_EXTENSION = fileURLToPath(new URL("./synthetic-user-benchmark-telemetry.mjs", import.meta.url));
const MAX_OUTPUT_BYTES = 1024 * 1024;
const TIMEOUT_MS = 120_000;

export type SyntheticUserBenchmarkRuntimeResult = {
	reply: string;
	toolTelemetry: BenchmarkToolTelemetry;
};

/** Runs one model turn with all model-visible tools disabled and records actual Pi telemetry. */
export function createPiSyntheticUserBenchmarkRuntime(piEntry: string, cwd: string) {
	return async (
		model: EvaluationModel,
		message: string,
		systemContext: string,
		onUsage: (usage: ModelUsage) => void,
	): Promise<SyntheticUserBenchmarkRuntimeResult> => runBenchmarkTurn(piEntry, cwd, model, message, systemContext, onUsage);
}

function runBenchmarkTurn(
	piEntry: string,
	cwd: string,
	model: EvaluationModel,
	message: string,
	systemContext: string,
	onUsage: (usage: ModelUsage) => void,
): Promise<SyntheticUserBenchmarkRuntimeResult> {
	const env = { ...process.env };
	delete env.PERSONAL_AGENT_TOKEN;
	delete env.QQ_MAIL_APP_PASSWORD;
	const args = [
		"--print", "--no-session", "--no-tools", "--no-extensions", "--extension", TELEMETRY_EXTENSION,
		"--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files",
		"--provider", model.provider, "--model", model.model, "--append-system-prompt", systemContext,
	];
	return new Promise((resolve, reject) => {
		const child = fork(piEntry, args, {
			cwd,
			env,
			execArgv: [],
			stdio: ["pipe", "pipe", "ignore", "ipc"],
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		const chunks: Buffer[] = [];
		let outputBytes = 0;
		let toolTelemetry: BenchmarkToolTelemetry | undefined;
		let usageCount = 0;
		let modelMismatch = false;
		let protocolError: Error | undefined;
		child.stdout?.on("data", (chunk: Buffer) => {
			outputBytes += chunk.length;
			if (outputBytes > MAX_OUTPUT_BYTES) {
				protocolError = new Error("synthetic_benchmark_output_limit_exceeded");
				child.kill();
				return;
			}
			chunks.push(chunk);
		});
		child.on("message", (value: unknown) => {
			try {
				const event = benchmarkRuntimeEvent(value);
				switch (event.kind) {
					case "usage":
						usageCount++;
						modelMismatch ||= event.provider !== model.provider || event.model !== model.model;
						onUsage(event.usage);
						break;
					case "tool_telemetry":
						toolTelemetry = event.telemetry;
						break;
				}
			} catch (error) {
				protocolError = error instanceof Error ? error : new Error(String(error));
				child.kill();
			}
		});
		child.on("error", reject);
		child.once("close", (code) => {
			if (protocolError !== undefined) reject(protocolError);
			else if (code !== 0) reject(new Error(`synthetic_benchmark_pi_exit:${code}`));
			else if (toolTelemetry === undefined) reject(new Error("synthetic_benchmark_tool_telemetry_missing"));
			else if (modelMismatch || usageCount === 0) reject(new Error("synthetic_benchmark_model_usage_unverified"));
			else resolve({ reply: Buffer.concat(chunks).toString("utf8"), toolTelemetry });
		});
		child.stdin?.on("error", reject).end(message);
	});
}

type RuntimeEvent =
	| { kind: "usage"; provider: string; model: string; usage: ModelUsage }
	| { kind: "tool_telemetry"; telemetry: BenchmarkToolTelemetry };

function benchmarkRuntimeEvent(value: unknown): RuntimeEvent {
	if (value === null || typeof value !== "object" || Array.isArray(value) || !("kind" in value)) {
		throw new Error("synthetic_benchmark_ipc_message_invalid");
	}
	switch (value.kind) {
		case "benchmark_model_usage":
			return {
				kind: "usage",
				provider: stringField(value, "provider"),
				model: stringField(value, "model"),
				usage: {
					tokens: positiveIntegerField(value, "tokens"),
					inputTokens: nonNegativeIntegerField(value, "inputTokens"),
					outputTokens: nonNegativeIntegerField(value, "outputTokens"),
					...normalizedUsageCost(value),
				},
			};
		case "benchmark_tool_telemetry":
			return { kind: "tool_telemetry", telemetry: telemetryFields(value) };
		default:
			throw new Error("synthetic_benchmark_ipc_message_kind_invalid");
	}
}

function telemetryFields(value: Record<string, unknown>): BenchmarkToolTelemetry {
	const telemetry = {
		registeredExtensionNames: stringArrayField(value, "registeredExtensionNames"),
		registeredToolDefinitions: stringArrayField(value, "registeredToolDefinitions"),
		registeredToolDefinitionCount: nonNegativeIntegerField(value, "registeredToolDefinitionCount"),
		modelVisibleToolNames: stringArrayField(value, "modelVisibleToolNames"),
		modelVisibleToolCount: nonNegativeIntegerField(value, "modelVisibleToolCount"),
		toolExecutionCount: nonNegativeIntegerField(value, "toolExecutionCount"),
		structuredToolCallCount: nonNegativeIntegerField(value, "structuredToolCallCount"),
		invalidStructuredCallCount: nonNegativeIntegerField(value, "invalidStructuredCallCount"),
		successfulToolExecutionCount: nonNegativeIntegerField(value, "successfulToolExecutionCount"),
	};
	if (telemetry.registeredToolDefinitionCount !== telemetry.registeredToolDefinitions.length ||
		telemetry.modelVisibleToolCount !== telemetry.modelVisibleToolNames.length) {
		throw new Error("synthetic_benchmark_ipc_tool_inventory_count_mismatch");
	}
	return telemetry;
}

function stringField(value: Record<string, unknown>, key: string): string {
	const field = value[key];
	if (typeof field !== "string") throw new Error(`synthetic_benchmark_ipc_string_invalid:${key}`);
	return field;
}

function stringArrayField(value: Record<string, unknown>, key: string): string[] {
	const field = value[key];
	if (!Array.isArray(field) || !field.every((item) => typeof item === "string")) {
		throw new Error(`synthetic_benchmark_ipc_string_array_invalid:${key}`);
	}
	return field;
}

function nonNegativeIntegerField(value: Record<string, unknown>, key: string): number {
	const field = value[key];
	if (typeof field !== "number" || !Number.isSafeInteger(field) || field < 0) {
		throw new Error(`synthetic_benchmark_ipc_integer_invalid:${key}`);
	}
	return field;
}

function positiveIntegerField(value: Record<string, unknown>, key: string): number {
	const field = nonNegativeIntegerField(value, key);
	if (field === 0) throw new Error(`synthetic_benchmark_ipc_integer_invalid:${key}`);
	return field;
}

function usageCost(value: Record<string, unknown>): number | null {
	const field = value.costUsd;
	if (field === null) return null;
	if (typeof field !== "number" || !Number.isFinite(field) || field < 0) {
		throw new Error("synthetic_benchmark_ipc_number_invalid:costUsd");
	}
	return field;
}

function normalizedUsageCost(value: Record<string, unknown>): Pick<ModelUsage, "costUsd" | "costSource"> {
	const costUsd = usageCost(value);
	const billed = value.billed;
	if (typeof billed !== "boolean") throw new Error("synthetic_benchmark_ipc_boolean_invalid:billed");
	if (costUsd === 0 && !billed) return { costUsd: null, costSource: "unavailable" };
	if (billed && costUsd !== null) return { costUsd, costSource: "provider" };
	if (costUsd !== null && costUsd > 0) return { costUsd, costSource: "catalog" };
	return { costUsd: null, costSource: "unavailable" };
}
