// Claims survive a worker restart and a late owner cannot overwrite the new owner's result.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EventInbox } from "../src/event-inbox.ts";
import { RunTrace } from "../src/run-trace.ts";
import type { TurnInput } from "../src/workflow-manager.ts";

test("reclaims a durable event only after expiration and fences stale completion", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-inbox-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const database = join(dir, "inbox.sqlite");
	const turn: TurnInput = { message: "first", taskKind: "conversation", sourcePaths: [], notify: true };
	const first = new EventInbox(database);
	const event = first.enqueue("source-first", "session", turn, 100);
	const beforeRestart = first.claim(100, 10);
	assert.ok(beforeRestart);
	first.close();
	const second = new EventInbox(database);
	try {
		second.enqueue("source-second", "session", { ...turn, message: "second" }, 100);
		assert.equal(second.claim(109, 10), undefined);
		const recovered = second.claim(110, 10);
		assert.ok(recovered);
		assert.equal(recovered.id, event.id);
		assert.equal(recovered.attempts, 2);
		second.complete(beforeRestart, "stale");
		assert.equal(second.get(event.id)?.status, "running");
		assert.deepEqual(second.notifications.pending(10), []);
		second.complete(recovered, "recovered");
		assert.equal(second.get(event.id)?.reply, "recovered");
		assert.equal(second.notifications.pending(10)[0]?.message, "recovered");
		assert.equal(second.notifications.acknowledge(event.id, 111), true);
		assert.equal(second.notifications.acknowledge(event.id, 112), true);
		assert.deepEqual(second.notifications.pending(10), []);
		const quiet = second.claim(113, 10);
		assert.ok(quiet);
		assert.equal(quiet.turn.message, "second");
		second.complete(quiet, " ");
		assert.deepEqual(second.notifications.pending(10), []);
	} finally {
		second.close();
	}
});

test("renews only the current, unexpired event claim while a workflow is running", () => {
	const inbox = new EventInbox(":memory:");
	try {
		inbox.enqueue("repo-task", "session", { taskKind: "repo-research", message: "analyse", sourcePaths: [] }, 100);
		const current = inbox.claim(100, 10);
		assert.ok(current);
		assert.ok(inbox.renew(current, 105, 10));
		assert.equal(inbox.claim(110, 10), undefined);
		assert.equal(inbox.renew(current, 115, 10), false);
		const recovered = inbox.claim(115, 10);
		assert.ok(recovered);
		assert.equal(inbox.renew(current, 116, 10), false);
		assert.ok(inbox.renew(recovered, 116, 10));
	} finally {
		inbox.close();
	}
});

test("Repo Coding keeps one run, workspace and profile across retries and process restarts", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-coding-run-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const database = join(dir, "inbox.sqlite");
	const turn: TurnInput = { taskKind: "repo-coding", projectId: "shortlink", message: "修复回归", sourcePaths: [] };
	const first = new EventInbox(database);
	const event = first.enqueue("coding-source", "session", turn, 100);
	const allocated = first.codingRuns.byEvent(event.id);
	assert.ok(allocated);
	assert.equal(event.codingRun?.runId, allocated.runId);
	assert.equal(event.codingRun?.workspaceId, allocated.workspaceId);
	const initial = first.claim(100, 10);
	assert.ok(initial);
	assert.equal(initial.turn.workspaceId, allocated.workspaceId);
	const profile = { taskKind: "repo-coding", projectId: "shortlink", profileVersions: [], config: {}, capturedAt: 100 };
	assert.deepEqual(first.codingRuns.pinProfile(event.id, initial.lease, profile, 101), profile);
	first.codingRuns.setWorkspace(event.id, initial.lease, {
		id: allocated.workspaceId, projectId: "shortlink", baseline: "a".repeat(40), source: "snapshot",
	}, 102);
	const traceCheckpoint = new RunTrace([], []).checkpoint();
	first.codingTasks.saveTraceCheckpoint(event.id, initial.lease, allocated.runId, traceCheckpoint, 103);
	first.retry(initial, "restart", 110);
	first.close();

	const second = new EventInbox(database);
	try {
		const duplicate = second.enqueue("coding-source", "session", { ...turn, message: "不覆盖原任务" }, 111);
		assert.equal(duplicate.id, event.id);
		assert.equal(duplicate.codingRun?.runId, allocated.runId);
		const recovered = second.claim(110, 10);
		assert.ok(recovered);
		assert.equal(recovered.turn.message, "修复回归");
		assert.equal(recovered.turn.workspaceId, allocated.workspaceId);
		assert.equal(second.codingRuns.get(allocated.runId)?.workspaceId, allocated.workspaceId);
		assert.equal(second.codingRuns.byEvent(event.id)?.baseRevision, "a".repeat(40));
		assert.deepEqual(second.codingRuns.byEvent(event.id)?.profileSnapshot, profile);
		assert.deepEqual(second.codingTasks.traceCheckpoint(allocated.runId), traceCheckpoint);
		assert.throws(() => second.codingTasks.saveTraceCheckpoint(event.id, initial.lease, allocated.runId, traceCheckpoint, 111),
			/coding_run_lease_lost/);
		second.complete(recovered, "完成");
		assert.equal(second.codingRuns.get(allocated.runId)?.status, "completed");
	} finally {
		second.close();
	}
});

test("parks a coding run for test approval and resumes the same DAG after restart", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-coding-approval-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const database = join(dir, "inbox.sqlite");
	const first = new EventInbox(database);
	const turn: TurnInput = { taskKind: "repo-coding", projectId: "shortlink", message: "修复回归", sourcePaths: [] };
	const event = first.enqueue("coding-approval", "session", turn, 100);
	const run = first.codingRuns.byEvent(event.id);
	assert.ok(run);
	const claim = first.claim(100, 100);
	assert.ok(claim);
	const plan = [
		{ id: "implement", role: "code" as const, objective: "修改代码", dependsOn: [] },
		{ id: "select-test", role: "test" as const, objective: "选择回归测试", dependsOn: ["implement"] },
		{ id: "review", role: "review" as const, objective: "审查改动", dependsOn: ["select-test"] },
	];
	first.codingTasks.savePlan(event.id, claim.lease, run.runId, 1, "initial", "a".repeat(64), plan, 101);
	first.codingTasks.startStep(event.id, claim.lease, run.runId, 1, "implement", "a".repeat(64), 102);
	first.codingTasks.finishStep(event.id, claim.lease, run.runId, 1, "implement", "completed", { kind: "completed" }, 103);
	first.codingTasks.startStep(event.id, claim.lease, run.runId, 1, "select-test", "b".repeat(64), 104);
	first.awaitCodingTest(claim, {
		runId: run.runId, workspaceId: run.workspaceId, revision: 1, stepId: "select-test",
		testId: "test-receipt", digest: "b".repeat(64), selection: { module: "shortlink", test: "CounterTest" },
	}, 105);
	assert.equal(first.get(event.id)?.status, "awaiting_approval");
	assert.equal(first.codingTasks.latest(run.runId)?.steps[1]?.status, "waiting_approval");
	assert.match(first.notifications.pending(10)[0]?.message ?? "", /test-receipt/);
	first.close();

	const second = new EventInbox(database);
	try {
		assert.equal(second.codingRuns.get(run.runId)?.status, "awaiting_approval");
		assert.equal(second.resumeCodingTest(run.workspaceId, "test-receipt", "passed", 110), true);
		assert.equal(second.get(event.id)?.status, "queued");
		assert.equal(second.codingTasks.latest(run.runId)?.steps[1]?.status, "completed");
		const resumed = second.claim(110, 100);
		assert.ok(resumed);
		assert.equal(resumed.turn.workspaceId, run.workspaceId);
		assert.equal(second.codingRuns.byEvent(event.id)?.runId, run.runId);
	} finally {
		second.close();
	}
});
