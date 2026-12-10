// Verifies credential redaction, trusted hashes, and byte-bounded process diagnostics.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	appendBenchmarkProcessDiagnostic, createProcessSha256Diagnostic, ProcessOutputTail,
	createProcessTextDiagnostic, processArgumentIsRedacted, redactProcessArguments, redactProcessText,
	type BenchmarkProcessDiagnosticRecord,
} from "../src/synthetic-user-process-diagnostics.ts";

test("redacts credential formats while preserving unrelated text", () => {
	const secrets = [
		"fake-bearer-credential-001", "fake-api-key-002", "fake-env-key-003", "fake-cookie-004",
		"fake-set-cookie-005", "fake-url-token-006", "fake-json-secret-007",
		"fake-long-token-008-abcdefghijklmnopqrstuvwxyz-0123456789", "fake-service-key-009",
		"fake-url-password-010", "fake-access-token-011", "fake-refresh-token-012",
	];
	const input = [
		"Authorization: Bearer " + secrets[0], "Bearer " + secrets[0],
		"api_key=" + secrets[1], "apiKey: " + secrets[1], "OPENAI_API_KEY=" + secrets[2],
		"SERVICE_API_KEY=" + secrets[8], "Cookie: session=" + secrets[3], "Set-Cookie: session=" + secrets[4],
		"https://example.invalid/path?token=" + secrets[5] + "&keep=public",
		"https://example.invalid/path?key=" + secrets[1] + "&keep=public",
		"https://example.invalid/path?secret=" + secrets[6] + "&keep=public",
		"https://example.invalid/path?password=" + secrets[9] + "&keep=public",
		"access_token=" + secrets[10], "refresh_token=" + secrets[11], "password=" + secrets[1],
		'{"client_secret":"' + secrets[6] + '","apiKey":"' + secrets[1] + '","authorization":"Bearer ' + secrets[0] + '","cookie":"' + secrets[3] + '"}',
		'{"client_secret":"fake-json\\\"credential-escaped"}', secrets[7], "public=unchanged",
	].join("\n");
	const result = redactProcessText(input);
	for (const secret of secrets) assert.equal(result.includes(secret), false);
	assert.match(result, /Authorization: Bearer \[REDACTED\]/);
	assert.match(result, /OPENAI_API_KEY=\[REDACTED\]/);
	assert.match(result, /SERVICE_API_KEY=\[REDACTED\]/);
	assert.match(result, /\?token=\[REDACTED\]&keep=public/);
	assert.match(result, /\?key=\[REDACTED\]&keep=public/);
	assert.match(result, /\?secret=\[REDACTED\]&keep=public/);
	assert.match(result, /\?password=\[REDACTED\]&keep=public/);
	assert.match(result, /public=unchanged/);
	assert.equal(result.includes('fake-json"credential-escaped'), false);
	for (const [name, value] of [
		["Authorization", secrets[0]], ["Bearer", secrets[0]], ["api_key", secrets[1]], ["apiKey", secrets[1]],
		["OPENAI_API_KEY", secrets[2]], ["SERVICE_API_KEY", secrets[8]], ["client_secret", secrets[6]], ["Cookie", secrets[3]],
		["Set-Cookie", secrets[4]], ["password", secrets[9]], ["secret", secrets[6]],
		["access_token", secrets[10]], ["refresh_token", secrets[11]],
	] as const) {
		const field = createProcessTextDiagnostic(name, "test_fixture", value);
		assert.equal(field.kind, "text");
		assert.equal(field.redacted, true);
		assert.equal(field.value.includes(value), false);
	}
	assert.deepEqual(createProcessTextDiagnostic("public", "test_fixture", "keep this value"), {
		kind: "text", name: "public", source: "test_fixture", value: "keep this value", redacted: false,
	});
});

test("redacts sensitive command values and tags the omitted runtime context hash", () => {
	const secret = "fake-command-token-013";
	const context = "a benchmark system prompt";
	const basePromptHash = createHash("sha256").update(context, "utf8").digest("hex");
	const args = redactProcessArguments([
		"--provider", "xinqiaoai", "--api-key", "a".repeat(64), "--token=" + secret,
		"--append-system-prompt", context, "-H", "Authorization: Bearer " + secret,
	]);
	const serialized = JSON.stringify(args);
	assert.equal(serialized.includes("a".repeat(64)), false);
	assert.equal(serialized.includes(secret), false);
	assert.equal(args[1]?.kind, "text");
	assert.equal(args[1]?.value, "xinqiaoai");
	assert.deepEqual(args[3], { kind: "text", name: "--api-key", source: "pi_cli", value: "[REDACTED]", redacted: true });
	assert.deepEqual(args[4], { kind: "text", name: "--token", source: "pi_cli", value: "--token=[REDACTED]", redacted: true });
	assert.deepEqual(args[6], {
		kind: "sha256", name: "systemContextSha256", source: "runtime_system_context", value: basePromptHash,
	});
	assert.equal(args.some((argument) => argument.kind === "text" && argument.value === context), false);
	assert.equal(args.every(processArgumentIsRedacted), true);
	assert.equal(redactProcessText(`[PROMPT_OMITTED sha256=${basePromptHash}]`) !== `[PROMPT_OMITTED sha256=${basePromptHash}]`, true);
	for (const flag of ["--secret", "--password", "--authorization", "--cookie"]) {
		const value = redactProcessArguments([flag, secret])[1];
		assert.deepEqual(value, { kind: "text", name: flag, source: "pi_cli", value: "[REDACTED]", redacted: true });
	}
});

test("keeps only an explicitly sourced SHA-256 field and rejects malformed or unknown fields", () => {
	const hash = "a".repeat(64);
	assert.deepEqual(createProcessSha256Diagnostic("systemContextSha256", "runtime_system_context", hash), {
		kind: "sha256", name: "systemContextSha256", source: "runtime_system_context", value: hash,
	});
	assert.throws(() => createProcessSha256Diagnostic("systemContextSha256", "unknown_source", hash),
		/benchmark_process_sha256_diagnostic_invalid/);
	assert.throws(() => createProcessSha256Diagnostic("systemContextSha256", "runtime_system_context", "not-a-hash"),
		/benchmark_process_sha256_diagnostic_invalid/);
	assert.throws(() => createProcessSha256Diagnostic("api_key", "runtime_system_context", hash),
		/benchmark_process_sha256_diagnostic_invalid/);
	const unmarked = redactProcessArguments([`unknown=${hash}`])[0];
	assert.equal(unmarked?.kind, "text");
	assert.equal(unmarked?.redacted, true);
	assert.equal(unmarked?.value.includes(hash), false);
	assert.equal(processArgumentIsRedacted({
		kind: "text", name: "api_key", source: "test_fixture", value: hash, redacted: false,
	}), false);
	assert.equal(processArgumentIsRedacted({
		kind: "text", name: "--password", source: "pi_cli", value: "short-secret", redacted: false,
	}), false);
	assert.equal(processArgumentIsRedacted({
		kind: "text", name: "unknown", source: "test_fixture", value: hash, redacted: false,
	}), false);
	const keyHash = "b".repeat(64);
	const apiKey = redactProcessArguments(["--api-key", keyHash])[1];
	assert.deepEqual(apiKey, { kind: "text", name: "--api-key", source: "pi_cli", value: "[REDACTED]", redacted: true });
});

test("serializes a trusted context hash beside a redacted Bearer credential", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pi-process-diagnostics-"));
	const logPath = join(directory, "diagnostics.jsonl");
	const secret = "fake-nearby-bearer-014";
	const args = redactProcessArguments([
		"--append-system-prompt", "system policy", "Authorization: Bearer " + secret,
	]);
	const hash = args.find((argument) => argument.kind === "sha256");
	assert.equal(hash?.kind, "sha256");
	if (hash?.kind !== "sha256") throw new Error("test_context_hash_missing");
	const authorization = args.find((argument) => argument.kind === "text" && argument.value.startsWith("Authorization:"));
	assert.deepEqual(authorization, {
		kind: "text", name: "argument", source: "pi_cli", value: "Authorization: Bearer [REDACTED]", redacted: true,
	});
	const diagnostics: BenchmarkProcessDiagnosticRecord["diagnostics"] = {
		processRunId: "process-run", command: "node", args, cwd: "C:/project",
		startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:00:01.000Z", durationMs: 1000,
		spawnError: null, processError: null, protocolError: null, modelError: null,
		exitCode: 0, signal: null, timedOut: false, spawned: true, exitEventReceived: true,
		closeEventReceived: true, stdoutBytes: 0, stderrBytes: 0, stdoutRedacted: "", stderrRedacted: "",
		stdoutTruncated: false, stderrTruncated: false, provider: "test-provider", model: "test-model",
		api: "test-api", endpointHost: "example.invalid", piRuntimeVersion: "test-version",
		requestStarted: true, requestCompleted: true, modelReplyReceived: true, usageEventCount: 1,
	};
	const record: BenchmarkProcessDiagnosticRecord = {
		runId: "run", stage: "workflow", scenarioId: "scenario", status: "completed", diagnostics,
	};
	try {
		await appendBenchmarkProcessDiagnostic(logPath, record);
		const saved = await readFile(logPath, "utf8");
		const roundTrip: unknown = JSON.parse(saved.trim());
		assert.deepEqual(roundTrip, record);
		assert.equal(saved.includes(hash.value), true);
		assert.equal(saved.includes(secret), false);
		assert.equal(saved.includes('"value":"Authorization: Bearer [REDACTED]"'), true);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("redacts credential values in JSON without changing public values", () => {
	const secret = "fake-json-credential-015";
	const result = redactProcessText(`{"api_key":"${secret}","public":"kept"}`);
	assert.equal(result.includes(secret), false);
	assert.match(result, /"api_key":"\[REDACTED\]"/);
	assert.match(result, /"public":"kept"/);
});

test("preserves long Windows paths while redacting long token-like values", () => {
	const path = "C:/Users/jiangtonghui/AppData/Roaming/npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js";
	const redactedArgs = redactProcessArguments([path]);
	assert.equal(redactedArgs[0]?.kind, "text");
	assert.equal(redactedArgs[0]?.value, path);
	assert.equal(redactProcessText(`failed while loading file://${path}`).includes(path), true);
	assert.equal(redactProcessText("diagnostic token-value-008-abcdefghijklmnopqrstuvwxyz-0123456789").includes("0123456789"), false);
});

test("retains only the bounded stream tail and marks truncation", () => {
	const output = new ProcessOutputTail();
	const prefix = Buffer.from("x ".repeat(40_000));
	const suffix = Buffer.from("HTTP 401 provider response");
	output.append(prefix);
	output.append(suffix);
	assert.equal(output.byteCount, prefix.length + suffix.length);
	assert.equal(output.truncated, true);
	assert.match(output.redactedText, /HTTP 401 provider response/);
});

test("empty process streams produce empty log fields", () => {
	const output = new ProcessOutputTail();
	assert.equal(output.byteCount, 0);
	assert.equal(output.truncated, false);
	assert.equal(output.redactedText, "");
});
