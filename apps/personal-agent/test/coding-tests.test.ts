import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { CodingTests, selectionOf } from "../src/coding-tests.ts";
import { CodingWorkspaces, workspaceGit } from "../src/coding-workspace.ts";
import { CODING_PATCH_APPLY, CODING_PATCH_PREVIEW } from "../src/runtime-tools.ts";
import type { SandboxExecution, SandboxRunContext } from "../src/sandbox-result.ts";

test("启动协调会清理上次运行留下的测试快照", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "personal-coding-reconcile-"));
	const snapshots = join(root, "snapshots");
	await mkdir(join(snapshots, "orphaned-test"), { recursive: true });
	const tests = new CodingTests(join(root, "coding.sqlite"), snapshots, {
		reconcile: async () => {},
		run: async () => ({ kind: "no_tests", count: 0 }),
	});
	t.after(async () => {
		tests.close();
		await rm(root, { recursive: true, force: true });
	});
	await tests.reconcile();
	assert.deepEqual(await readdir(snapshots), []);
});

test("审批只执行已审核差异，真实通过的定向测试允许提交工作区", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "personal-coding-git-"));
	let tests: CodingTests | undefined;
	t.after(async () => {
		tests?.close();
		await rm(root, { recursive: true, force: true });
	});
	const source = join(root, "source");
	const path = "module/src/main/java/example/Counter.java";
	const testPath = "module/src/test/java/example/CounterTest.java";
	await mkdir(dirname(join(source, path)), { recursive: true });
	await mkdir(dirname(join(source, testPath)), { recursive: true });
	await writeFile(join(source, path), "class Counter { int count() { return 1; } }\n");
	await writeFile(join(dirname(join(source, testPath)), "ExistingTest.java"), "class ExistingTest {}\n");
	const workspaces = new CodingWorkspaces(join(root, "workspaces"), new Map([["shortlink", source]]));
	const workspace = await workspaces.checkout("shortlink");
	assert.ok(workspace);
	const database = join(root, "coding.sqlite");
	const snapshots = join(root, "snapshots");
	let invocations = 0;
	let approvedTestId = "";
	const initial = new CodingTests(database, snapshots, {
		reconcile: async () => {},
		run: async () => ({ kind: "no_tests", count: 0 }),
	});
	const selection = { module: "module", test: "example.CounterTest#counts" };
	const stale = await initial.request(workspace, selection);
	initial.close();

	tests = new CodingTests(database, snapshots, {
		reconcile: async () => {},
		run: async (snapshot, target, context) => {
			assert.deepEqual(target, selection);
			assert.notEqual(snapshot, workspace.root);
			assert.equal(await readFile(join(snapshot, path), "utf8"), "class Counter { int count() { return 2; } }\n");
			assert.equal(await workspaceGit(snapshot, ["status", "--porcelain"]), "");
			assert.equal(context.testId, approvedTestId);
			assert.equal(context.runId, "run-fixture");
			assert.equal(context.workspaceId, workspace.reference.id);
			assert.equal(context.baselineCommit, workspace.reference.baseline);
			assert.equal(context.approvedDigest, receipt.digest);
			await writeFile(join(snapshot, path), "test process mutation");
			invocations++;
			return {
				kind: "passed", count: 1,
				execution: {
					...context,
					imageDigest: "maven:test@sha256:fixture",
					policyVersion: "java-maven-v1",
					commandProfile: "java-maven-test",
					exitCode: 0,
					elapsedMs: 12,
					timedOut: false,
					oomKilled: false,
					resourceUsage: { cpuUsageMicros: 100, memoryPeakBytes: 2048, oomKillCount: 0 },
					counts: { count: 1, testsRun: 1, failures: 0, errors: 0, skipped: 0 },
					stdout: "Tests run: 1",
					stderr: "",
					stdoutTruncated: false,
					stderrTruncated: false,
					artifactReferences: [],
					artifactCollectionWarning: null,
					cleanupStatus: "succeeded",
					cleanupErrors: [],
				},
			};
		},
	});
	const tools = workspace.tools();
	for (const change of [
		{ path, before: "return 1", after: "return 2" },
		{ path: testPath, before: null, after: "class CounterTest {}\n" },
	]) {
		const preview = await tools.invoke(CODING_PATCH_PREVIEW, change);
		assert.equal(preview.isError, undefined, preview.text);
		assert.equal((await tools.invoke(CODING_PATCH_APPLY, JSON.parse(preview.text))).isError, undefined);
	}
	assert.deepEqual(await tests.approve(workspace, stale.id, stale.digest), { kind: "conflict", reason: "workspace_changed" });
	const receipt = await tests.request(workspace, selection);
	approvedTestId = receipt.id;
	assert.equal((await tests.request(workspace, selection)).id, receipt.id);
	assert.deepEqual(await tests.commit(workspace, receipt.id, "修复计数回归"), { kind: "conflict", reason: "passing_test_required" });
	const approved = await tests.approve(workspace, receipt.id, receipt.digest, "run-fixture");
	assert.ok(approved && approved.kind === "receipt");
	assert.equal(approved.receipt.status, "passed");
	assert.equal(approved.receipt.execution?.testId, receipt.id);
	assert.equal(approved.receipt.execution?.runId, "run-fixture");
	assert.ok(approved.receipt.execution?.attemptId);
	assert.deepEqual(tests.get(workspace, receipt.id), approved.receipt);
	assert.deepEqual(await tests.approve(workspace, receipt.id, receipt.digest), approved);
	assert.equal(invocations, 1);
	assert.equal(await readFile(join(workspace.root, path), "utf8"), "class Counter { int count() { return 2; } }\n");
	assert.deepEqual(await readdir(snapshots), []);
	tests.close();
	tests = new CodingTests(database, snapshots, {
		reconcile: async () => {},
		run: async () => ({ kind: "failed", count: 0 }),
	});
	assert.deepEqual(tests.get(workspace, receipt.id), approved.receipt);
	const committed = await tests.commit(workspace, receipt.id, "修复计数回归");
	assert.equal(committed.kind, "committed", JSON.stringify(committed));
	assert.equal(await workspaceGit(workspace.root, ["status", "--porcelain"]), "");
	assert.match(await workspaceGit(workspace.root, ["show", "--format=", "--name-only", "HEAD"]), /CounterTest\.java/);
	assert.deepEqual(await tests.commit(workspace, receipt.id, "重复提交"), { kind: "conflict", reason: "no_pending_changes" });
	assert.equal(selectionOf({ module: "../other", test: selection.test }), undefined);
	assert.equal(selectionOf({ module: selection.module, test: "*" }), undefined);
});

test("重启后只重跑摘要仍匹配的已批准测试并续接任务", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "personal-coding-recovery-"));
	let tests: CodingTests | undefined;
	t.after(async () => {
		tests?.close();
		await rm(root, { recursive: true, force: true });
	});
	const source = join(root, "source");
	const completedSource = join(root, "completed-source");
	const path = "module/src/main/java/example/Counter.java";
	await mkdir(dirname(join(source, path)), { recursive: true });
	await mkdir(dirname(join(completedSource, path)), { recursive: true });
	await writeFile(join(source, path), "class Counter { int count() { return 1; } }\n");
	await writeFile(join(completedSource, path), "class Counter { int count() { return 1; } }\n");
	const workspaces = new CodingWorkspaces(join(root, "workspaces"), new Map([
		["shortlink", source], ["completed", completedSource],
	]));
	const workspace = await workspaces.checkout("shortlink");
	assert.ok(workspace);
	const completedWorkspace = await workspaces.checkout("completed");
	assert.ok(completedWorkspace);
	const database = join(root, "coding.sqlite");
	const snapshots = join(root, "snapshots");
	const executions: SandboxRunContext[] = [];
	tests = new CodingTests(database, snapshots, {
		reconcile: async () => {},
		run: async (_snapshot, _selection, context) => {
			executions.push(context);
			return { kind: "passed", count: 1 };
		},
	});
	const selection = { module: "module", test: "example.CounterTest" };
	const stale = await tests.request(workspace, selection);
	const interrupted = new DatabaseSync(database);
	interrupted.prepare("UPDATE coding_test_requests SET status = 'running' WHERE id = ?").run(stale.id);
	const completed = await tests.request(completedWorkspace, selection);
	interrupted.prepare("UPDATE coding_test_requests SET status = 'passed', count = 1 WHERE id = ?").run(completed.id);
	interrupted.close();
	await writeFile(join(completedWorkspace.root, path), "class Counter { int count() { return 2; } }\n");
	await writeFile(join(workspace.root, path), "class Counter { int count() { return 2; } }\n");
	const approved = await tests.request(workspace, selection);
	assert.notEqual(approved.id, stale.id);
	const running = new DatabaseSync(database);
	running.prepare("UPDATE coding_test_requests SET status = 'running' WHERE id = ?").run(approved.id);
	running.close();
	const pending = await tests.request(workspace, selection);
	assert.notEqual(pending.id, approved.id);
	tests.close();
	tests = new CodingTests(database, snapshots, {
		reconcile: async () => {},
		run: async (_snapshot, _selection, context) => {
			executions.push(context);
			return { kind: "passed", count: 1, execution: sandboxExecutionFor(context) };
		},
	});

	const recovered = await tests.recoverAfterRestart(workspaces, (testId) => testId === approved.id ? "run-fixture" : undefined);
	assert.deepEqual(recovered.map(({ sandbox: _sandbox, ...record }) => record), [
		{ testId: stale.id, workspaceId: workspace.reference.id, outcome: "failed" },
		{ testId: completed.id, workspaceId: completedWorkspace.reference.id, outcome: "failed" },
		{ testId: approved.id, workspaceId: workspace.reference.id, outcome: "passed" },
	]);
	assert.equal(recovered[2]?.sandbox?.attemptId, executions[0]?.attemptId);
	assert.equal(recovered[2]?.sandbox?.resourceUsage.memoryPeakBytes, 2048);
	assert.equal(recovered[2]?.sandbox?.counts.testsRun, 1);
	assert.equal(executions.length, 1);
	assert.equal(executions[0]?.testId, approved.id);
	assert.equal(executions[0]?.runId, "run-fixture");
	assert.equal(executions[0]?.approvedDigest, approved.digest);
	assert.notEqual(executions[0]?.attemptId, undefined);
	assert.equal(tests.get(workspace, stale.id)?.status, "failed");
	assert.equal(tests.get(completedWorkspace, completed.id)?.status, "failed");
	assert.equal(tests.get(workspace, approved.id)?.status, "passed");
	assert.equal(tests.get(workspace, pending.id)?.status, "pending");
});

function sandboxExecutionFor(context: SandboxRunContext): SandboxExecution {
	return {
		...context,
		imageDigest: "sha256:image-digest",
		policyVersion: "java-test-v1",
		commandProfile: "java-maven-test",
		exitCode: 0,
		elapsedMs: 25,
		timedOut: false,
		oomKilled: false,
		resourceUsage: { cpuUsageMicros: 200, memoryPeakBytes: 2048, oomKillCount: 0 },
		counts: { count: 1, testsRun: 1, failures: 0, errors: 0, skipped: 0 },
		stdout: "TEST_OUTPUT_MUST_NOT_ENTER_RECOVERY",
		stderr: "",
		stdoutTruncated: false,
		stderrTruncated: false,
		artifactReferences: [],
		artifactCollectionWarning: null,
		cleanupStatus: "succeeded",
		cleanupErrors: [],
	};
}
