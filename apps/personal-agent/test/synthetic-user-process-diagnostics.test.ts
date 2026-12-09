// Verifies redaction and byte-bounded retention for benchmark process diagnostics.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	ProcessOutputTail, redactProcessArguments, redactProcessText,
} from "../src/synthetic-user-process-diagnostics.ts";

test("redacts common credential formats without retaining their values", () => {
	const secrets = [
		"fake-bearer-credential-001",
		"fake-api-key-002",
		"fake-env-key-003",
		"fake-cookie-004",
		"fake-set-cookie-005",
		"fake-url-token-006",
		"fake-json-secret-007",
		"fake-long-token-008-abcdefghijklmnopqrstuvwxyz-0123456789",
	];
	const input = [
		"Authorization: Bearer " + secrets[0],
		"Bearer " + secrets[0],
		"api_key=" + secrets[1],
		"apiKey: " + secrets[1],
		"OPENAI_API_KEY=" + secrets[2],
		"Cookie: session=" + secrets[3],
		"Set-Cookie: session=" + secrets[4],
		"https://example.invalid/path?token=" + secrets[5] + "&keep=public",
		'{"client_secret":"' + secrets[6] + '"}',
		'{"client_secret":"fake-json\\\"credential-escaped"}',
		secrets[7],
	].join("\n");
	const result = redactProcessText(input);
	for (const secret of secrets) assert.equal(result.includes(secret), false);
	assert.match(result, /Authorization: Bearer \[REDACTED\]/);
	assert.match(result, /OPENAI_API_KEY=\[REDACTED\]/);
	assert.match(result, /\?token=\[REDACTED\]&keep=public/);
	assert.equal(result.includes('fake-json"credential-escaped'), false);
});

test("redacts sensitive command arguments and omits the prompt with a digest", () => {
	const secret = "fake-command-token-009";
	const args = redactProcessArguments([
		"--provider", "xinqiaoai", "--api-key", secret, "--token=" + secret,
		"--append-system-prompt", "synthetic private prompt", "-H", "Authorization: Bearer " + secret,
	]);
	const joined = args.join(" ");
	assert.equal(joined.includes(secret), false);
	assert.match(joined, /--api-key \[REDACTED\]/);
	assert.match(joined, /--token=\[REDACTED\]/);
	assert.match(joined, /PROMPT_OMITTED sha256=/);
	assert.equal(args.includes("synthetic private prompt"), false);
});

test("preserves long Windows paths while redacting long token-like values", () => {
	const path = "C:/Users/jiangtonghui/AppData/Roaming/npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js";
	const redactedArgs = redactProcessArguments([path]);
	assert.equal(redactedArgs[0], path);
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
