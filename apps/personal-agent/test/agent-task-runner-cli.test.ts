// Verifies Runner metadata and call budgets with a local Pi protocol fixture.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(testDirectory, "../../..");
const runnerCli = resolve(repositoryRoot, "apps/personal-agent/src/agent-task-runner-cli.ts");

test("records complete execution configuration and budget rejections without a provider", async () => {
	const temporaryDirectory = await mkdtemp(join(tmpdir(), "agent-task-runner-cli-"));
	try {
		const piEntry = join(temporaryDirectory, "fake-pi.mjs");
		const outputPath = join(temporaryDirectory, "run.json");
		await writeFile(piEntry, fakePiEntry, "utf8");
		const stdout = execFileSync(process.execPath, [
			"--disable-warning=ExperimentalWarning", runnerCli,
			"--pi-entry", piEntry,
			"--provider", "fixture-provider",
			"--model", "fixture-model",
			"--split", "test",
			"--output", outputPath,
		], { cwd: repositoryRoot, encoding: "utf8" });
		const run = JSON.parse(await readFile(outputPath, "utf8")) as {
			metadata: {
				suiteSha256: string | null;
				sourceSnapshots: readonly unknown[];
				provider: string;
				model: string;
				piCliVersion: string;
				piEntryPath: string;
				nodeVersion: string;
				operatingSystem: { platform: string; release: string; architecture: string };
				split: string;
				taskFamilyId: string | null;
				caseIds: readonly string[];
				repetitions: number;
				maxToolCalls: number | null;
				timeoutMs: number;
				generationSettings: string;
				startedAt: string;
			};
			attempts: readonly { toolCalls: number; toolBudgetRejections: number | null }[];
			summary: { toolBudgetRejections: number | null; totalCostUsd: number | null };
		};
		const stdoutReport = JSON.parse(stdout) as { metadata: { piCliVersion: string; maxToolCalls: number } };

		assert.equal(run.metadata.suiteSha256, null);
		assert.deepEqual(run.metadata.sourceSnapshots, []);
		assert.equal(run.metadata.provider, "fixture-provider");
		assert.equal(run.metadata.model, "fixture-model");
		assert.equal(run.metadata.piCliVersion, "mock-pi 1.0.0");
		assert.equal(run.metadata.piEntryPath, await realpath(piEntry));
		assert.equal(run.metadata.nodeVersion, process.version);
		assert.equal(run.metadata.operatingSystem.platform, process.platform);
		assert.equal(run.metadata.split, "test");
		assert.equal(run.metadata.taskFamilyId, null);
		assert.deepEqual(run.metadata.caseIds, ["sim-005-cross-session-memory", "sim-006-checkpoint-recovery"]);
		assert.equal(run.metadata.repetitions, 1);
		assert.equal(run.metadata.maxToolCalls, 24);
		assert.equal(run.metadata.timeoutMs, 120_000);
		assert.equal(run.metadata.generationSettings, "pi_provider_defaults");
		assert.ok(Number.isFinite(Date.parse(run.metadata.startedAt)));
		assert.equal(run.attempts.length, 2);
		assert.ok(run.attempts.every(({ toolCalls, toolBudgetRejections }) => toolCalls === 25 && toolBudgetRejections === 1));
		assert.equal(run.summary.toolBudgetRejections, 2);
		assert.equal(run.summary.totalCostUsd, null);
		assert.equal(stdoutReport.metadata.piCliVersion, "mock-pi 1.0.0");
		assert.equal(stdoutReport.metadata.maxToolCalls, 24);
	} finally {
		await rm(temporaryDirectory, { recursive: true, force: true });
	}
});

test("rejects a nonpositive tool-call budget before starting Pi", () => {
	const result = spawnSync(process.execPath, [
		"--disable-warning=ExperimentalWarning", runnerCli,
		"--pi-entry", "unused-entry.mjs",
		"--provider", "fixture-provider",
		"--model", "fixture-model",
		"--split", "test",
		"--max-tool-calls", "0",
		"--output", "unused-output.json",
	], { cwd: repositoryRoot, encoding: "utf8" });

	assert.equal(result.status, 1);
	assert.match(result.stderr, /max-tool-calls/);
});

const fakePiEntry = `
if (process.argv.includes("--version")) {
  process.stdout.write("mock-pi 1.0.0\\n");
} else {
  const chunks = [];
  process.stdin.on("data", (chunk) => chunks.push(chunk));
  process.stdin.on("end", async () => {
    const prompt = Buffer.concat(chunks).toString("utf8");
    const toolName = prompt.includes("sim-005-cross-session-memory")
      ? "personal_memory_search"
      : "personal_repo_search";
    for (let id = 1; id <= 25; id++) {
      await new Promise((resolve) => process.send({ kind: "invoke", id, name: toolName, args: { query: "cache" } }, resolve));
    }
    await new Promise((resolve) => process.send({
      kind: "model_usage", provider: "fixture-provider", model: "fixture-model", tokens: 10, costUsd: null, billed: false,
    }, resolve));
    process.stdout.write("Fixture response.");
  });
}
`;
