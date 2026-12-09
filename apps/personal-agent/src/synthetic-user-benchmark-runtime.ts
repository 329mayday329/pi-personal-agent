// Runs a Synthetic User Benchmark turn and preserves bounded, redacted Pi process diagnostics.

import { fork, type ChildProcess, type ForkOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import type { ModelUsage } from "./runtime-tools.ts";
import type { EvaluationModel } from "./pi-runtime.ts";
import type { BenchmarkToolTelemetry } from "./synthetic-user-tool-protocol.ts";
import {
	ProcessOutputTail, redactProcessArguments, redactProcessText, type BenchmarkProcessDiagnostics,
} from "./synthetic-user-process-diagnostics.ts";

const TELEMETRY_EXTENSION = fileURLToPath(new URL("./synthetic-user-benchmark-telemetry.mjs", import.meta.url));
const MAX_REPLY_BYTES = 1024 * 1024;
const TIMEOUT_MS = 120_000;

export type SyntheticUserBenchmarkRuntimeMetadata = {
	api: string;
	endpointHost: string;
	piRuntimeVersion: string;
};
export type SyntheticUserBenchmarkRuntimeResult = {
	reply: string;
	toolTelemetry: BenchmarkToolTelemetry;
	processDiagnostics: BenchmarkProcessDiagnostics;
};

type BenchmarkChild = Pick<ChildProcess, "stdin" | "stdout" | "stderr" | "kill"> & {
	once(event: "spawn", listener: () => void): BenchmarkChild;
	once(event: "exit" | "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): BenchmarkChild;
	on(event: "message", listener: (value: unknown) => void): BenchmarkChild;
	on(event: "error", listener: (error: Error) => void): BenchmarkChild;
};
export type BenchmarkProcessSpawner = (modulePath: string, args: string[], options: ForkOptions) => BenchmarkChild;

/** Carries a sanitized failure code and the completed child process record. */
export class SyntheticUserBenchmarkProcessError extends Error {
	readonly diagnostics: BenchmarkProcessDiagnostics;

	constructor(message: string, diagnostics: BenchmarkProcessDiagnostics) {
		super(message);
		this.name = "SyntheticUserBenchmarkProcessError";
		this.diagnostics = diagnostics;
	}
}

/** Runs one model turn with all model-visible tools disabled and captures its actual process telemetry. */
export function createPiSyntheticUserBenchmarkRuntime(
	piEntry: string,
	cwd: string,
	metadata: SyntheticUserBenchmarkRuntimeMetadata,
	spawnProcess: BenchmarkProcessSpawner = forkProcess,
) {
	return async (
		model: EvaluationModel,
		message: string,
		systemContext: string,
		onUsage: (usage: ModelUsage) => void,
	): Promise<SyntheticUserBenchmarkRuntimeResult> => runBenchmarkTurn(
		piEntry, cwd, model, message, systemContext, onUsage, metadata, spawnProcess,
	);
}

function forkProcess(modulePath: string, args: string[], options: ForkOptions): BenchmarkChild {
	return fork(modulePath, args, options);
}

function runBenchmarkTurn(
	piEntry: string,
	cwd: string,
	model: EvaluationModel,
	message: string,
	systemContext: string,
	onUsage: (usage: ModelUsage) => void,
	metadata: SyntheticUserBenchmarkRuntimeMetadata,
	spawnProcess: BenchmarkProcessSpawner,
): Promise<SyntheticUserBenchmarkRuntimeResult> {
	const env = { ...process.env };
	delete env.PERSONAL_AGENT_TOKEN;
	delete env.QQ_MAIL_APP_PASSWORD;
	const args = [
		"--print", "--no-session", "--no-tools", "--no-extensions", "--extension", TELEMETRY_EXTENSION,
		"--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files",
		"--provider", model.provider, "--model", model.model, "--append-system-prompt", systemContext,
	];
	const processRunId = randomUUID();
	const startedAt = new Date().toISOString();
	const start = performance.now();
	const stdoutTail = new ProcessOutputTail();
	const stderrTail = new ProcessOutputTail();
	const replyChunks: Buffer[] = [];
	let stdoutBytes = 0;
	let stderrBytes = 0;
	let replyBytes = 0;
	let outputLimitExceeded = false;
	let timedOut = false;
	let spawned = false;
	let exitEventReceived = false;
	let closeEventReceived = false;
	let stdoutEnded = false;
	let stderrEnded = false;
	let exitCode: number | null = null;
	let signal: NodeJS.Signals | null = null;
	let spawnError: string | null = null;
	let processError: string | null = null;
	let protocolError: string | null = null;
	let modelError: string | null = null;
	let usageEventCount = 0;
	let toolTelemetry: BenchmarkToolTelemetry | undefined;
	let modelMismatch = false;
	let settled = false;
	let timeout: ReturnType<typeof setTimeout> | undefined;
	let child: BenchmarkChild;

	const diagnosticsOf = (): BenchmarkProcessDiagnostics => {
		const reply = Buffer.concat(replyChunks).toString("utf8");
		return {
			processRunId,
			command: process.execPath,
			args: redactProcessArguments([piEntry, ...args]),
			cwd,
			startedAt,
			endedAt: new Date().toISOString(),
			durationMs: performance.now() - start,
			spawnError,
			processError,
			protocolError,
			modelError,
			exitCode,
			signal,
			timedOut,
			spawned,
			exitEventReceived,
			closeEventReceived,
			stdoutBytes,
			stderrBytes,
			stdoutRedacted: stdoutTail.redactedText,
			stderrRedacted: stderrTail.redactedText,
			stdoutTruncated: stdoutTail.truncated || outputLimitExceeded,
			stderrTruncated: stderrTail.truncated,
			provider: model.provider,
			model: model.model,
			api: metadata.api,
			endpointHost: metadata.endpointHost,
			piRuntimeVersion: metadata.piRuntimeVersion,
			requestStarted: usageEventCount > 0 ? true : "unknown",
			requestCompleted: usageEventCount > 0 ? true : "unknown",
			modelReplyReceived: usageEventCount > 0 && reply.trim() !== "",
			usageEventCount,
		};
	};
	const failure = (reason: string): SyntheticUserBenchmarkProcessError =>
		new SyntheticUserBenchmarkProcessError(reason, diagnosticsOf());

	try {
		child = spawnProcess(piEntry, args, {
			cwd,
			env,
			execArgv: [],
			stdio: ["pipe", "pipe", "pipe", "ipc"],
		});
	} catch (error) {
		// Process creation can throw a non-Error value at this operating-system boundary.
		spawnError = redactProcessText(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
		return Promise.reject(failure("synthetic_benchmark_pi_spawn_failed"));
	}

	// ChildProcess stdio handles are nullable at the Node process boundary.
	if (child.stdout === null || child.stderr === null || child.stdin === null) {
		processError = "required_process_stream_unavailable";
		child.kill();
		return Promise.reject(failure("synthetic_benchmark_process_stream_missing"));
	}
	const stdout = child.stdout;
	const stderr = child.stderr;
	const stdin = child.stdin;

	return new Promise((resolve, reject) => {
		const finish = (): void => {
			if (settled || !closeEventReceived || !stdoutEnded || !stderrEnded) return;
			settled = true;
			if (timeout !== undefined) clearTimeout(timeout);
			const diagnostics = diagnosticsOf();
			const reply = Buffer.concat(replyChunks).toString("utf8");
			if (protocolError !== null) reject(new SyntheticUserBenchmarkProcessError(protocolError, diagnostics));
			else if (timedOut) reject(new SyntheticUserBenchmarkProcessError("synthetic_benchmark_pi_timeout", diagnostics));
			else if (spawnError !== null) {
				reject(new SyntheticUserBenchmarkProcessError("synthetic_benchmark_pi_process_error", diagnostics));
			} else if (modelError !== null) {
				reject(new SyntheticUserBenchmarkProcessError("synthetic_benchmark_pi_model_error", diagnostics));
			} else if (signal !== null) {
				reject(new SyntheticUserBenchmarkProcessError(`synthetic_benchmark_pi_signal:${signal}`, diagnostics));
			} else if (exitCode !== 0) {
				reject(new SyntheticUserBenchmarkProcessError(`synthetic_benchmark_pi_exit:${exitCode}`, diagnostics));
			} else if (processError !== null) {
				reject(new SyntheticUserBenchmarkProcessError("synthetic_benchmark_pi_process_error", diagnostics));
			} else if (modelMismatch || usageEventCount === 0) {
				reject(new SyntheticUserBenchmarkProcessError("synthetic_benchmark_model_usage_unverified", diagnostics));
			} else if (toolTelemetry === undefined) {
				reject(new SyntheticUserBenchmarkProcessError("synthetic_benchmark_tool_telemetry_missing", diagnostics));
			} else {
				resolve({ reply, toolTelemetry, processDiagnostics: diagnostics });
			}
		};

		stdout.on("data", (chunk: Buffer) => {
			stdoutTail.append(chunk);
			stdoutBytes += chunk.length;
			const remaining = MAX_REPLY_BYTES - replyBytes;
			if (remaining > 0) {
				const retained = chunk.subarray(0, remaining);
				replyChunks.push(retained);
				replyBytes += retained.length;
			}
			if (stdoutBytes > MAX_REPLY_BYTES && !outputLimitExceeded) {
				outputLimitExceeded = true;
				protocolError = "synthetic_benchmark_output_limit_exceeded";
				child.kill();
			}
		});
		stderr.on("data", (chunk: Buffer) => {
			stderrTail.append(chunk);
			stderrBytes += chunk.length;
		});
		stdout.once("end", () => {
			stdoutEnded = true;
			finish();
		});
		stdout.once("close", () => {
			stdoutEnded = true;
			finish();
		});
		stderr.once("end", () => {
			stderrEnded = true;
			finish();
		});
		stderr.once("close", () => {
			stderrEnded = true;
			finish();
		});
		child.once("spawn", () => { spawned = true; });
		child.once("exit", (code, exitSignal) => {
			exitEventReceived = true;
			exitCode = code;
			signal = exitSignal;
		});
		child.on("message", (value: unknown) => {
			try {
				const event = benchmarkRuntimeEvent(value);
				switch (event.kind) {
					case "usage":
						usageEventCount++;
						modelMismatch ||= event.provider !== model.provider || event.model !== model.model;
						onUsage(event.usage);
						break;
					case "tool_telemetry":
						toolTelemetry = event.telemetry;
						break;
					case "model_error":
						modelError = redactProcessText(event.message);
						break;
				}
			} catch (error) {
				protocolError = redactProcessText(error instanceof Error ? error.message : String(error));
				child.kill();
			}
		});
		child.on("error", (error: Error) => {
			const message = redactProcessText(`${error.name}: ${error.message}`);
			if (!spawned) spawnError = message;
			else processError = message;
		});
		child.once("close", (code, closeSignal) => {
			closeEventReceived = true;
			exitCode = code;
			signal = closeSignal;
			if (timeout !== undefined) clearTimeout(timeout);
			finish();
		});
		stdin.on("error", (error: Error) => {
			processError = redactProcessText(`${error.name}: ${error.message}`);
		});
		timeout = setTimeout(() => {
			timedOut = true;
			child.kill();
		}, TIMEOUT_MS);
		timeout.unref();
		stdin.end(message);
	});
}

type RuntimeEvent =
	| { kind: "usage"; provider: string; model: string; usage: ModelUsage }
	| { kind: "tool_telemetry"; telemetry: BenchmarkToolTelemetry }
	| { kind: "model_error"; message: string };

function benchmarkRuntimeEvent(value: unknown): RuntimeEvent {
	// IPC payloads cross a process boundary and must be validated before use.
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
					tokens: nonNegativeIntegerField(value, "tokens"),
					inputTokens: nonNegativeIntegerField(value, "inputTokens"),
					outputTokens: nonNegativeIntegerField(value, "outputTokens"),
					...normalizedUsageCost(value),
				},
			};
		case "benchmark_model_error":
			return { kind: "model_error", message: stringField(value, "message") };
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
