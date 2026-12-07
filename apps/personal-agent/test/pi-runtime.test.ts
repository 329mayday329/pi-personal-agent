// Verifies that benchmark runtime failures across Pi's process bridge are surfaced.

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPiEvaluationRuntime } from "../src/pi-runtime.ts";
import { REPO_SEARCH, type TurnTools } from "../src/runtime-tools.ts";

test("reports a Pi tool bridge failure after preserving observed usage", async () => {
	const temporaryDirectory = await mkdtemp(join(tmpdir(), "pi-runtime-"));
	try {
		const piEntry = join(temporaryDirectory, "fake-pi.mjs");
		await writeFile(piEntry, fakePiEntry, "utf8");
		const usage: number[] = [];
		const tools: TurnTools = {
			names: [REPO_SEARCH],
			invoke: async () => {
				throw new Error("fixture_tool_bridge_failure");
			},
		};
		const runtime = createPiEvaluationRuntime(piEntry, temporaryDirectory);

		await assert.rejects(
			() => runtime({ provider: "fixture-provider", model: "fixture-model" }, "question", "context",
				(sample) => usage.push(sample.tokens), tools),
			/evaluation_tool_ipc_failed/,
		);
		assert.deepEqual(usage, [10]);
	} finally {
		await rm(temporaryDirectory, { recursive: true, force: true });
	}
});

const fakePiEntry = `
process.on("message", (reply) => {
  if (reply?.kind !== "tool_reply") return;
  process.send({
    kind: "model_usage", provider: "fixture-provider", model: "fixture-model", tokens: 10, costUsd: null, billed: false,
  }, () => {
    process.stdout.write("Fixture response.");
    process.disconnect();
  });
});
process.send({ kind: "invoke", id: 1, name: "personal_repo_search", args: { query: "cache" } });
process.stdin.resume();
`;
