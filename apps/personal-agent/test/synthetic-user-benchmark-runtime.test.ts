// Verifies the isolated no-tool runtime and telemetry extension with a fake Pi process.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	createPiSyntheticUserBenchmarkRuntime, SyntheticUserBenchmarkProcessError,
	type BenchmarkProcessSpawner,
	type SyntheticUserBenchmarkRuntimeMetadata,
} from "../src/synthetic-user-benchmark-runtime.ts";
import { appendBenchmarkProcessDiagnostic } from "../src/synthetic-user-process-diagnostics.ts";
import { installBenchmarkTelemetry } from "../src/synthetic-user-benchmark-telemetry.mjs";

const FAKE_METADATA: SyntheticUserBenchmarkRuntimeMetadata = {
	api: "fake-api", endpointHost: "fake.invalid", piRuntimeVersion: "fake-pi-v1",
};
const FAKE_USAGE = {
	kind: "benchmark_model_usage", provider: "test-provider", model: "test-model",
	tokens: 3, inputTokens: 2, outputTokens: 1, costUsd: null, billed: false,
};
const FAKE_ZERO_USAGE = { ...FAKE_USAGE, tokens: 0, inputTokens: 0, outputTokens: 0 };
const FAKE_TELEMETRY = {
	kind: "benchmark_tool_telemetry", registeredExtensionNames: ["synthetic-user-benchmark-telemetry"],
	registeredToolDefinitions: [], registeredToolDefinitionCount: 0, modelVisibleToolNames: [],
	modelVisibleToolCount: 0, toolExecutionCount: 0, structuredToolCallCount: 0,
	invalidStructuredCallCount: 0, successfulToolExecutionCount: 0,
};

type FakeChildOptions = {
	stdout?: string;
	stderr?: string;
	exitCode?: number | null;
	signal?: NodeJS.Signals | null;
	spawnError?: string;
	usage?: boolean;
	zeroUsage?: boolean;
	modelError?: string;
	telemetry?: boolean;
	holdStreams?: boolean;
	hang?: boolean;
};

class FakeChild extends EventEmitter {
	readonly stdin = new PassThrough();
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly closed: Promise<void>;
	#resolveClosed!: () => void;
	#streamsEnded = false;
	#started = false;
	#closed = false;
	readonly #options: FakeChildOptions;
	killCount = 0;

	constructor(options: FakeChildOptions) {
		super();
		this.#options = options;
		this.closed = new Promise((resolve) => { this.#resolveClosed = resolve; });
	}

	start(): void {
		if (this.#started) return;
		this.#started = true;
		if (this.#options.spawnError !== undefined) {
			this.emit("error", new Error(this.#options.spawnError));
			this.close(null, null, false);
			return;
		}
		this.emit("spawn");
		if (this.#options.stderr !== undefined) this.stderr.write(this.#options.stderr);
		if (this.#options.stdout !== undefined) this.stdout.write(this.#options.stdout);
		if (this.#options.usage === true) this.emit("message", FAKE_USAGE);
		if (this.#options.zeroUsage === true) this.emit("message", FAKE_ZERO_USAGE);
		if (this.#options.modelError !== undefined) {
			this.emit("message", {
				kind: "benchmark_model_error", provider: "test-provider", model: "test-model",
				message: this.#options.modelError,
			});
		}
		if (this.#options.telemetry === true) this.emit("message", FAKE_TELEMETRY);
		if (this.#options.hang === true) return;
		this.close(this.#options.exitCode === undefined ? 0 : this.#options.exitCode,
			this.#options.signal === undefined ? null : this.#options.signal);
	}

	close(code: number | null, signal: NodeJS.Signals | null, emitExit = true): void {
		if (this.#closed) return;
		this.#closed = true;
		if (emitExit) this.emit("exit", code, signal);
		this.emit("close", code, signal);
		this.#resolveClosed();
		if (!this.#options.holdStreams) this.endStreams();
	}

	endStreams(): void {
		if (this.#streamsEnded) return;
		this.#streamsEnded = true;
		this.stdout.end();
		this.stderr.end();
	}

	kill(): boolean {
		this.killCount++;
		this.close(null, "SIGTERM");
		return true;
	}
}

function fakeSpawner(options: FakeChildOptions, onSpawn?: (child: FakeChild) => void): BenchmarkProcessSpawner {
	return (_modulePath, _args, _spawnOptions) => {
		const child = new FakeChild(options);
		onSpawn?.(child);
		queueMicrotask(() => child.start());
		return child;
	};
}

function fakeRuntime(spawner: BenchmarkProcessSpawner) {
	return createPiSyntheticUserBenchmarkRuntime("C:/fake/pi.js", process.cwd(), FAKE_METADATA, spawner);
}

test("fake Pi runtime sends only the explicit telemetry extension and exposes zero tools", async () => {
	const runtime = createPiSyntheticUserBenchmarkRuntime(
		fileURLToPath(new URL("./fixtures/synthetic-user-benchmark-pi.mjs", import.meta.url)),
		process.cwd(),
		FAKE_METADATA,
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
	assert.equal(result.processDiagnostics.exitCode, 0);
	assert.equal(result.processDiagnostics.closeEventReceived, true);
	assert.equal(result.processDiagnostics.stderrRedacted, "");
	assert.equal(result.processDiagnostics.stderrBytes, 0);
	assert.equal(result.processDiagnostics.modelReplyReceived, true);
	assert.match(result.processDiagnostics.processRunId, /^[0-9a-f-]{36}$/);
	assert.equal(result.processDiagnostics.provider, "test-provider");
	assert.equal(result.processDiagnostics.api, "fake-api");
	assert.equal(result.processDiagnostics.endpointHost, "fake.invalid");
	assert.equal(result.processDiagnostics.piRuntimeVersion, "fake-pi-v1");
	assert.equal(result.processDiagnostics.args.some((argument) => argument.kind === "text" && argument.value === "context"), false);
	assert.equal(usages.length, 1);
});

test("captures ordinary stderr when Pi exits successfully", async () => {
	const runtime = fakeRuntime(fakeSpawner({
		stdout: "reply", stderr: "startup warning\n", usage: true, telemetry: true,
	}));
	const result = await runtime({ provider: "test-provider", model: "test-model" }, "message", "context", () => {});
	assert.equal(result.reply, "reply");
	assert.equal(result.processDiagnostics.exitCode, 0);
	assert.equal(result.processDiagnostics.stderrRedacted, "startup warning\n");
	assert.equal(result.processDiagnostics.stderrBytes, Buffer.byteLength("startup warning\n"));
});

test("accepts zero-token model usage emitted before a reply", async () => {
	const runtime = fakeRuntime(fakeSpawner({ stdout: "reply", zeroUsage: true, telemetry: true }));
	const result = await runtime({ provider: "test-provider", model: "test-model" }, "message", "context", () => {});
	assert.equal(result.processDiagnostics.usageEventCount, 1);
	assert.equal(result.processDiagnostics.requestStarted, true);
	assert.equal(result.processDiagnostics.requestCompleted, true);
	assert.equal(result.processDiagnostics.modelReplyReceived, true);
});

test("preserves redacted Pi model errors in process diagnostics", async () => {
	const secret = "fake-provider-error-secret-002";
	const runtime = fakeRuntime(fakeSpawner({
		modelError: `HTTP 401 Authorization: Bearer ${secret}`,
		telemetry: true,
	}));
	const error = await runtime({ provider: "test-provider", model: "test-model" }, "message", "context", () => {})
		.catch((value: unknown) => value);
	assert.ok(error instanceof SyntheticUserBenchmarkProcessError);
	assert.equal(error.diagnostics.modelError, "HTTP 401 Authorization: Bearer [REDACTED]");
	assert.equal(error.diagnostics.usageEventCount, 0);
	assert.equal(error.diagnostics.modelError.includes(secret), false);
});

test("captures stderr provider errors after exit code 1 and redacts credentials", async () => {
	const secret = "fake-provider-error-secret-001";
	const childRef: { current: FakeChild | undefined } = { current: undefined };
	const runtime = fakeRuntime(fakeSpawner({ stdout: "startup output", stderr: "HTTP 401 Unauthorized\nAuthorization: Bearer " + secret + "\n", exitCode: 1 },
		(child) => { childRef.current = child; }));
	const request = runtime({ provider: "test-provider", model: "test-model" }, "message", "context", () => {});
	assert.ok(childRef.current);
	await childRef.current.closed;
	const error = await request.catch((value: unknown) => value);
	assert.ok(error instanceof SyntheticUserBenchmarkProcessError);
	assert.equal(error.diagnostics.exitCode, 1);
	assert.equal(error.diagnostics.signal, null);
	assert.equal(error.diagnostics.spawned, true);
	assert.equal(error.diagnostics.exitEventReceived, true);
	assert.equal(error.diagnostics.closeEventReceived, true);
	assert.equal(error.diagnostics.stdoutRedacted, "startup output");
	assert.match(error.diagnostics.stderrRedacted, /HTTP 401 Unauthorized/);
	assert.match(error.diagnostics.stderrRedacted, /Authorization: Bearer \[REDACTED\]/);
	assert.equal(error.diagnostics.stderrRedacted.includes(secret), false);
	assert.equal(error.diagnostics.usageEventCount, 0);
	assert.equal(error.diagnostics.requestStarted, "unknown");
	assert.equal(error.diagnostics.modelReplyReceived, false);
});

test("waits for both output streams to end after close", async () => {
	const childRef: { current: FakeChild | undefined } = { current: undefined };
	const runtime = fakeRuntime(fakeSpawner({ stdout: "reply", usage: true, telemetry: true, holdStreams: true },
		(child) => { childRef.current = child; }));
	let settled = false;
	const request = runtime({ provider: "test-provider", model: "test-model" }, "message", "private prompt", () => {})
		.then((result) => { settled = true; return result; });
	assert.ok(childRef.current);
	await childRef.current.closed;
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(settled, false);
	childRef.current.endStreams();
	const result = await request;
	assert.equal(settled, true);
	assert.equal(result.reply, "reply");
	assert.equal(result.processDiagnostics.closeEventReceived, true);
});

test("records spawn errors without fabricating an exit code", async () => {
	const runtime = fakeRuntime(fakeSpawner({ spawnError: "spawn failed with fake-api-key=secret-value" }));
	const error = await runtime({ provider: "test-provider", model: "test-model" }, "message", "context", () => {})
		.catch((value: unknown) => value);
	assert.ok(error instanceof SyntheticUserBenchmarkProcessError);
	assert.match(error.diagnostics.spawnError ?? "", /spawn failed/);
	assert.equal(error.diagnostics.spawnError?.includes("secret-value"), false);
	assert.equal(error.diagnostics.spawned, false);
	assert.equal(error.diagnostics.exitCode, null);
	assert.equal(error.diagnostics.exitEventReceived, false);
});

test("records a signal separately from an exit code", async () => {
	const runtime = fakeRuntime(fakeSpawner({ signal: "SIGTERM", exitCode: null }));
	const error = await runtime({ provider: "test-provider", model: "test-model" }, "message", "context", () => {})
		.catch((value: unknown) => value);
	assert.ok(error instanceof SyntheticUserBenchmarkProcessError);
	assert.equal(error.diagnostics.exitCode, null);
	assert.equal(error.diagnostics.signal, "SIGTERM");
	assert.equal(error.diagnostics.exitEventReceived, true);
});

test("bounds large stdout and stderr while preserving truncation and the log tail", async () => {
	const largeStdout = "reply ".repeat(190_000);
	const largeStderr = "startup ".repeat(10_000) + "HTTP 401 final provider error";
	const childRef: { current: FakeChild | undefined } = { current: undefined };
	const runtime = fakeRuntime(fakeSpawner({ stdout: largeStdout, stderr: largeStderr, exitCode: 1 },
		(child) => { childRef.current = child; }));
	const error = await runtime({ provider: "test-provider", model: "test-model" }, "message", "context", () => {})
		.catch((value: unknown) => value);
	assert.ok(error instanceof SyntheticUserBenchmarkProcessError);
	assert.equal(error.diagnostics.stdoutBytes, Buffer.byteLength(largeStdout));
	assert.equal(error.diagnostics.stderrBytes, Buffer.byteLength(largeStderr));
	assert.equal(error.diagnostics.stdoutTruncated, true);
	assert.equal(error.diagnostics.stderrTruncated, true);
	assert.match(error.diagnostics.stderrRedacted, /HTTP 401 final provider error/);
	assert.equal(childRef.current?.killCount, 1);
});

test("assigns unique processRunIds and records empty stderr", async () => {
	const runtime = fakeRuntime(fakeSpawner({ stdout: "reply", usage: true, telemetry: true }));
	const first = await runtime({ provider: "test-provider", model: "test-model" }, "message", "context", () => {});
	const second = await runtime({ provider: "test-provider", model: "test-model" }, "message", "context", () => {});
	assert.notEqual(first.processDiagnostics.processRunId, second.processDiagnostics.processRunId);
	assert.equal(first.processDiagnostics.stderrRedacted, "");
	assert.equal(first.processDiagnostics.stderrBytes, 0);
	assert.equal(first.processDiagnostics.usageEventCount, 1);
	assert.equal(first.processDiagnostics.requestStarted, true);
	assert.equal(first.processDiagnostics.requestCompleted, true);
});

test("writes one JSONL diagnostic record for each fake Pi process", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-process-diagnostics-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const logPath = join(directory, "process-diagnostics.jsonl");
	const secret = "fake-sidecar-secret-010";
	const failed = await fakeRuntime(fakeSpawner({ stderr: `Authorization: Bearer ${secret}`, exitCode: 1 }))(
		{ provider: "test-provider", model: "test-model" }, "message", "context", () => {},
	).catch((value: unknown) => value);
	assert.ok(failed instanceof SyntheticUserBenchmarkProcessError);
	const succeeded = await fakeRuntime(fakeSpawner({ stdout: "reply", usage: true, telemetry: true }))(
		{ provider: "test-provider", model: "test-model" }, "message", "context", () => {},
	);
	await appendBenchmarkProcessDiagnostic(logPath, {
		runId: "fake-run", stage: "workflow", scenarioId: "fake-scenario", status: "failed", diagnostics: failed.diagnostics,
	});
	await appendBenchmarkProcessDiagnostic(logPath, {
		runId: "fake-run", stage: "workflow", scenarioId: "fake-scenario", status: "completed", diagnostics: succeeded.processDiagnostics,
	});
	const log = await readFile(logPath, "utf8");
	assert.notEqual(failed.diagnostics.processRunId, succeeded.processDiagnostics.processRunId);
	assert.equal(log.trimEnd().split("\n").length, 2);
	assert.equal(log.split(failed.diagnostics.processRunId).length - 1, 1);
	assert.equal(log.split(succeeded.processDiagnostics.processRunId).length - 1, 1);
	assert.match(log, /Authorization: Bearer \[REDACTED\]/);
	assert.equal(log.includes(secret), false);
});

test("captures timeout and terminates the fake child", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const childRef: { current: FakeChild | undefined } = { current: undefined };
	const runtime = fakeRuntime(fakeSpawner({ hang: true }, (child) => { childRef.current = child; }));
	const request = runtime({ provider: "test-provider", model: "test-model" }, "message", "context", () => {})
		.catch((value: unknown) => value);
	await new Promise<void>((resolve) => setImmediate(resolve));
	t.mock.timers.tick(120_001);
	const error = await request;
	assert.ok(error instanceof SyntheticUserBenchmarkProcessError);
	assert.equal(error.diagnostics.timedOut, true);
	assert.equal(error.diagnostics.signal, "SIGTERM");
	assert.equal(childRef.current?.killCount, 1);
});

test("telemetry extension registers no tools and reports actual inventory and execution events", () => {
	const handlers = new Map<string, (event: never) => void>();
	const sent: unknown[] = [];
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
			stopReason: "stop",
			content: [{ type: "toolCall", name: "unknown" }],
			usage: { totalTokens: 1, input: 1, output: 0, cost: { total: 0, totalFromProvider: false } },
			provider: "fixture",
			model: "fixture",
		},
	} as never);
	handlers.get("message_end")!({
		message: {
			role: "assistant",
			stopReason: "error",
			errorMessage: "HTTP 401 from fixture",
			content: [],
			usage: { totalTokens: 0, input: 0, output: 0, cost: { total: 0, totalFromProvider: false } },
			provider: "fixture-provider",
			model: "fixture-model",
		},
	} as never);
	assert.deepEqual(sent[1], {
		kind: "benchmark_model_error",
		provider: "fixture-provider",
		model: "fixture-model",
		message: "HTTP 401 from fixture",
	});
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
