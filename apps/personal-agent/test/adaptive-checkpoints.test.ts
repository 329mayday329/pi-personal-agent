import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AdaptiveCheckpoint } from "../src/adaptive-checkpoints.ts";
import { type AdaptiveProgress, type DelegateRuntime, runAdaptiveWorkflow } from "../src/adaptive-workflow.ts";
import { EventInbox } from "../src/event-inbox.ts";
import { replayRun, RunTrace } from "../src/run-trace.ts";
import { resolvePolicy } from "../src/runtime-policy.ts";

test("恢复同一事件时沿已存的依赖图继续，完成步骤不重跑", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-adaptive-checkpoint-"));
	let restarted: EventInbox | undefined;
	t.after(async () => {
		restarted?.close();
		await rm(directory, { recursive: true, force: true });
	});
	const database = join(directory, "inbox.sqlite");
	const sources = [{ path: "Counter.java", content: "int count = 1;" }];
	const policy = resolvePolicy({ planning: { mode: "adaptive" } }, undefined);
	const calls: string[] = [];
	const runtime: DelegateRuntime = async ({ role, message }) => {
		if (role === "planner") {
			calls.push(role);
			return JSON.stringify({ tasks: [
				{ id: "locate", objective: "定位计数源码", dependsOn: [] },
				{ id: "verify", objective: "验证计数行为", dependsOn: ["locate"] },
			] });
		}
		if (role === "reviewer") {
			calls.push(role);
			return '{"kind":"accepted"}';
		}
		const input = JSON.parse(message) as { currentTask: { taskId: string }; dependencies: { taskId: string }[] };
		calls.push(input.currentTask.taskId);
		if (input.currentTask.taskId === "verify") assert.deepEqual(input.dependencies.map(({ taskId }) => taskId), ["locate"]);
		return JSON.stringify({ kind: "verified", summary: input.currentTask.taskId, evidence: [{ path: "Counter.java", line: 1, quote: "count = 1" }] });
	};
	const first = new EventInbox(database);
	const event = first.enqueue("first", "session", { taskKind: "repo-research", message: "检查计数", sourcePaths: [] }, 0);
	const oldClaim = first.claim(0, 20);
	assert.ok(oldClaim);
	const initialTrace = new RunTrace([], []);
	const starting = {
		startedAt: 0, revision: "fixed", memories: [], memoryIndexVersion: 12,
		profile: { taskKind: "repo-research", profileVersions: [], config: {}, capturedAt: 0 },
		toolCalls: [], chargedCalls: 0, peakToolConcurrency: 0,
	};
	try {
		await assert.rejects(runAdaptiveWorkflow(runtime, "检查计数", "", undefined, sources, policy, initialTrace, {
			save(progress) {
				first.checkpoints.save(event.id, oldClaim.lease, { kind: "planning", checkpoint: {
					...starting, progress, trace: initialTrace.checkpoint(),
				} });
				if (progress.completed.length === 1) throw new Error("simulate process exit");
			},
		}), /simulate process exit/);
	} finally {
		first.close();
	}

	const reopened = new EventInbox(database);
	restarted = reopened;
	const claim = reopened.claim(21, 20);
	assert.ok(claim);
	assert.equal(claim.id, event.id);
	const saved = reopened.checkpoints.get(event.id);
	assert.equal(saved?.kind, "planning");
	const checkpoint: AdaptiveCheckpoint = saved.checkpoint;
	assert.equal(checkpoint.memoryIndexVersion, 12);
	assert.deepEqual(checkpoint.progress.pending.map(({ id }) => id), ["verify"]);
	assert.throws(() => reopened.checkpoints.save(event.id, oldClaim.lease, saved), /adaptive_lease_lost/);
	const restoredTrace = new RunTrace([], [], checkpoint.trace);
	const report = await runAdaptiveWorkflow(runtime, "检查计数", "", undefined, sources, policy, restoredTrace, {
		previous: checkpoint.progress,
		save: (progress) => reopened.checkpoints.save(event.id, claim.lease, { kind: "planning", checkpoint: {
			...checkpoint, progress, trace: restoredTrace.checkpoint(),
		} }),
	});
	assert.equal(report.quality, "accepted");
	assert.deepEqual(calls, ["planner", "locate", "verify", "reviewer"]);
	assert.deepEqual(replayRun(restoredTrace.finish(null, "completed", 30)).divergences, []);
	reopened.complete(claim, "两个子任务已验证");
	assert.equal(reopened.get(event.id)?.status, "completed");
	assert.equal(reopened.checkpoints.get(event.id), undefined);
});

test("并行批次中的子任务完成时单独保存检查点", async () => {
	const policy = resolvePolicy({ planning: { mode: "adaptive" }, workflow: { execution: "parallel", maxParallel: 2 } }, undefined);
	const sources = [{ path: "Counter.java", content: "int count = 1;" }];
	const trace = new RunTrace([], []);
	const started: string[] = [];
	const result = '{"kind":"verified","summary":"已验证","evidence":[{"path":"Counter.java","line":1,"quote":"count = 1"}]}';
	const runtime: DelegateRuntime = async ({ role, message }) => {
		assert.notEqual(role, "reviewer");
		if (role === "planner") return JSON.stringify({ tasks: [
			{ id: "fast", objective: "核对声明", dependsOn: [] },
			{ id: "slow", objective: "核对调用", dependsOn: [] },
		] });
		const { currentTask } = JSON.parse(message) as { currentTask: { taskId: string } };
		started.push(currentTask.taskId);
		return currentTask.taskId === "fast" ? result : new Promise<string>(() => {});
	};
	let previous: AdaptiveProgress | undefined;
	await assert.rejects(runAdaptiveWorkflow(runtime, "核对代码", "", undefined, sources, policy, trace, {
		save(progress) {
			if (progress.completed.length === 1) {
				previous = progress;
				throw new Error("simulate interruption while another node is pending");
			}
		},
	}), /simulate interruption/);
	assert.deepEqual(started, ["fast", "slow"]);
	assert.ok(previous);
	assert.deepEqual(previous.batch, ["slow"]);
	const recovered = await runAdaptiveWorkflow(async ({ role, message }) => {
		assert.notEqual(role, "planner");
		if (role === "reviewer") return '{"kind":"accepted"}';
		const { currentTask } = JSON.parse(message) as { currentTask: { taskId: string } };
		assert.equal(currentTask.taskId, "slow");
		return result;
	}, "核对代码", "", undefined, sources, policy, trace, { previous, save: () => {} });
	assert.equal(recovered.quality, "accepted");
	assert.deepEqual(recovered.findings.map(({ taskId }) => taskId), ["fast", "slow"]);
});
