import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SandboxExecutionStore } from "../src/sandbox-execution-store.ts";
import type { SandboxRunContext } from "../src/sandbox-result.ts";

test("持久化沙箱检查点，并将重启前的运行态尝试恢复为中断后销毁", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-store-"));
	const database = join(root, "sandbox.sqlite");
	const run: SandboxRunContext = {
		attemptId: "attempt-1",
		sandboxId: "sandbox-1",
		testId: "test-1",
		runId: "run-1",
		workspaceId: "workspace-1",
		baselineCommit: "baseline-1",
		workspaceDigest: "approved-1",
		approvedDigest: "approved-1",
	};
	let store = new SandboxExecutionStore(database);
	context.after(async () => {
		store.close();
		await rm(root, { recursive: true, force: true });
	});
	store.create(run, "pi-agent-test-sandbox-1", "maven:test@sha256:fixture", "java-maven-v1", 1);
	store.transition(run.attemptId, "preparing", 2);
	store.transition(run.attemptId, "ready", 3);
	store.transition(run.attemptId, "running", 4);
	store.close();

	store = new SandboxExecutionStore(database);
	assert.equal(store.get(run.attemptId)?.runId, run.runId);
	assert.equal(store.get(run.attemptId)?.approvedDigest, run.approvedDigest);
	store.reconcile(5);
	assert.equal(store.get(run.attemptId)?.status, "destroyed");
	assert.equal(store.get(run.attemptId)?.outcome, "interrupted");
	assert.deepEqual(store.history(run.attemptId).map(({ status }) => status), [
		"created", "preparing", "ready", "running", "interrupted", "destroyed",
	]);
});
