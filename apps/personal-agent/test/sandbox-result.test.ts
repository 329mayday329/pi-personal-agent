import assert from "node:assert/strict";
import { test } from "node:test";
import { collectMavenTestCounts, collectSandboxOutput } from "../src/sandbox-result.ts";

test("沙箱输出先清理终端控制码和凭证，再限制 Observation 字节数", () => {
	const secret = `sk-${"x".repeat(32)}`;
	const output = collectSandboxOutput(`\u001b[31mToken ${secret} ${secret}\u001b[0m`, "汉".repeat(6_000), false, true);
	assert.equal(output.stdout, "Token [REDACTED] [REDACTED]");
	assert.equal(output.stdoutTruncated, false);
	assert.ok(Buffer.byteLength(output.stderr) <= 16 * 1024);
	assert.equal(output.stderrTruncated, true);
});

test("Maven 结果只统计选中的测试类并分别保留失败、错误和跳过数量", () => {
	const output = [
		"Tests run: 4, Failures: 1, Errors: 1, Skipped: 1, Time elapsed: 0.02 s -- in example.CounterTest",
		"Tests run: 8, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.02 s -- in duplicate.CounterTest",
		"Tests run: 7, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.02 s -- in example.OtherTest",
	].join("\n");
	assert.deepEqual(collectMavenTestCounts(output, { module: "demo", test: "example.CounterTest#counts" }), {
		count: 3, testsRun: 4, failures: 1, errors: 1, skipped: 1,
	});
});
