import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DockerSandboxRuntime, type DockerCommand } from "../src/sandbox-runtime.ts";
import { SandboxExecutionStore } from "../src/sandbox-execution-store.ts";
import { MAX_SANDBOX_ARTIFACT_FILE_BYTES, SandboxArtifactStore } from "../src/sandbox-artifact-store.ts";
import type { SandboxRunContext } from "../src/sandbox-result.ts";

const image = `maven:3.9.9-eclipse-temurin-17@sha256:${"a".repeat(64)}`;

test("Docker 沙箱限制权限并只执行获批的 Maven 测试", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-"));
	const snapshots = join(root, "snapshots");
	const cache = join(root, "maven-repository");
	const store = new SandboxExecutionStore(join(root, "sandbox.sqlite"));
	const artifacts = new SandboxArtifactStore(join(root, "artifacts"));
	context.after(async () => {
		store.close();
		await rm(root, { recursive: true, force: true });
	});
	const testId = "00000000-0000-4000-8000-000000000001";
	const snapshot = join(snapshots, testId);
	await mkdir(join(snapshot, "module/src/test/java/example"), { recursive: true });
	await mkdir(join(cache, "org/example"), { recursive: true });
	await writeFile(join(snapshot, "module/src/test/java/example/CounterTest.java"), "class CounterTest {}\n");
	await writeFile(join(cache, "org/example/demo.pom"), "<project/>\n");
	const calls: { args: string[]; timeoutMs: number; maxBuffer: number }[] = [];
	let testExitCode = 0;
	let testTimedOut = false;
	let testFailures = 0;
	let cleanupFailed = false;
	let resourceMetricsAvailable = true;
	let simulateOom = false;
	let resourceProbeCount = 0;
	let reportPath = "/workspace/module/target/surefire-reports/TEST-example.CounterTest.xml";
	const docker: DockerCommand = async (args, timeoutMs, maxBuffer) => {
		calls.push({ args, timeoutMs, maxBuffer });
		if (args[0] === "exec" && args.includes("mvn")) {
			return {
				exitCode: testExitCode,
				stdout: `\u001b[31mTests run: 2, Failures: ${testFailures}, Errors: 0, Skipped: 0, Time elapsed: 0.02 s -- in example.CounterTest\u001b[0m\nToken sk-${"b".repeat(32)}\n`,
				stderr: "test stderr",
				stdoutTruncated: false,
				stderrTruncated: false,
				timedOut: testTimedOut,
			};
		}
		if (args[0] === "exec" && args.includes("find")) {
			return dockerResult(0, `${reportPath}\n`);
		}
		if (args[0] === "exec" && args.includes("head")) {
			assert.equal(args[args.indexOf("-c") + 1], String(MAX_SANDBOX_ARTIFACT_FILE_BYTES + 1));
			return dockerResult(0, "<testsuite>token ghp_abcdefghijklmnopqrstuvwxyz123456</testsuite>\n");
		}
		if (args[0] === "exec" && args.some((argument) => argument.includes("/sys/fs/cgroup"))) {
			if (!resourceMetricsAvailable) return dockerResult(1);
			resourceProbeCount++;
			const after = resourceProbeCount % 2 === 0;
			return dockerResult(0, `cpu.stat\nusage_usec ${after ? 350 : 100}\nmemory.peak\n${after ? 8000 : 4000}\n` +
				`memory.events\noom_kill ${after && simulateOom ? 1 : 0}\n`);
		}
		if (args[0] === "ps") return dockerResult(0, `${"a".repeat(64)}\n`);
		if (args[0] === "rm" && args[2]?.startsWith("pi-agent-test-") && cleanupFailed) return dockerResult(1);
		return dockerResult(0, "container-id\n");
	};
	const runtime = new DockerSandboxRuntime(image, cache, snapshots, docker, store, artifacts);
	await runtime.reconcile();
	const firstContext = sandboxContext(testId);
	const selection = { module: "demo", test: "example.CounterTest#counts" };
	const passed = await runtime.run(snapshot, selection, firstContext);
	assert.equal(passed.kind, "passed");
	assert.equal(passed.count, 2);
	assert.ok(passed.execution);
	const { elapsedMs, ...execution } = passed.execution;
	assert.ok(elapsedMs >= 0);
	assert.deepEqual(execution, {
		...firstContext,
		imageDigest: image,
		policyVersion: "java-maven-v1",
		commandProfile: "java-maven-test",
		workspaceDigest: "approved-digest",
		exitCode: 0,
		timedOut: false,
		oomKilled: false,
		resourceUsage: { cpuUsageMicros: 250, memoryPeakBytes: 8000, oomKillCount: 0 },
		counts: { count: 2, testsRun: 2, failures: 0, errors: 0, skipped: 0 },
		stdout: `Tests run: 2, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.02 s -- in example.CounterTest\nToken [REDACTED]\n`,
		stderr: "test stderr",
		stdoutTruncated: false,
		stderrTruncated: false,
		artifactReferences: passed.execution.artifactReferences,
		artifactCollectionWarning: null,
		cleanupStatus: "succeeded",
		cleanupErrors: [],
	});
	assert.equal(store.get(firstContext.attemptId)?.status, "destroyed");
	assert.equal(store.get(firstContext.attemptId)?.outcome, "passed");
	assert.equal(store.get(firstContext.attemptId)?.artifactReferences.length, 1);
	const reportReference = passed.execution.artifactReferences[0];
	assert.ok(reportReference);
	const savedReport = await readFile(join(root, "artifacts", reportReference), "utf8");
	assert.match(savedReport, /\[REDACTED\]/);
	assert.doesNotMatch(savedReport, /ghp_/);
	assert.deepEqual(store.history(firstContext.attemptId).map(({ status }) => status), [
		"created", "preparing", "ready", "running", "succeeded", "cleaning", "destroyed",
	]);
	const create = calls.find(({ args }) => args[0] === "create");
	assert.ok(create);
	for (const setting of [
		"--network=none", "--read-only", "--cap-drop=ALL",
		"--security-opt=no-new-privileges=true", "--pids-limit=128", "--memory=2g", "--cpus=2", "--entrypoint=/bin/sh",
	]) assert.ok(create.args.includes(setting));
	const prepare = calls.find(({ args }) => args[0] === "exec" && args.includes("chown"));
	assert.ok(prepare);
	assert.ok(prepare.args.includes("--user=0:0"));
	const execute = calls.find(({ args }) => args[0] === "exec" && args.includes("mvn"));
	assert.ok(execute);
	assert.ok(execute.args.includes("--user=10001:10001"));
	assert.ok(execute.args.includes("-Dmaven.repo.local=/maven-cache"));
	assert.ok(execute.args.includes("-Duser.home=/tmp"));
	assert.ok(execute.args.includes("-Dtest=example.CounterTest#counts"));
	assert.equal(create.timeoutMs, 30_000);
	assert.equal(create.maxBuffer, 1024 * 1024);
	assert.deepEqual(await readdir(snapshots), [testId]);
	assert.equal(calls.some(({ args }) => args[0] === "rm" && args[1] === "--force" && args[2] === "a".repeat(64)), true);
	assert.equal(calls.some(({ args }) => args[0] === "cp" && args[2] === `pi-agent-test-${firstContext.sandboxId}:/workspace/`), true);
	assert.equal(calls.some(({ args }) => args[0] === "cp" && args[2] === `pi-agent-test-${firstContext.sandboxId}:/maven-cache/`), true);
	assert.equal(calls.some(({ args }) => args[0] === "rm" && args[2] === `pi-agent-test-${firstContext.sandboxId}`), true);
	testExitCode = 1;
	const failed = await runtime.run(snapshot, selection, sandboxContext(testId));
	assert.equal(failed.kind, "failed");
	assert.equal(failed.count, 2);
	assert.equal(failed.execution?.exitCode, 1);
	testExitCode = 0;
	testFailures = 1;
	const testFailure = await runtime.run(snapshot, selection, sandboxContext(testId));
	assert.equal(testFailure.kind, "failed");
	assert.equal(testFailure.execution?.counts.failures, 1);
	testFailures = 0;
	reportPath = "/workspace/../../outside/target/surefire-reports/TEST-example.CounterTest.xml";
	const rejectedReport = await runtime.run(snapshot, selection, sandboxContext(testId));
	assert.equal(rejectedReport.kind, "passed");
	assert.deepEqual(rejectedReport.execution?.artifactReferences, []);
	assert.equal(rejectedReport.execution?.artifactCollectionWarning, "report_path_rejected");
	reportPath = "/workspace/module/target/surefire-reports/TEST-example.CounterTest.xml";
	testTimedOut = true;
	const timedOut = await runtime.run(snapshot, selection, sandboxContext(testId));
	assert.equal(timedOut.kind, "failed");
	assert.equal(timedOut.execution?.timedOut, true);
	testTimedOut = false;
	testExitCode = 137;
	resourceMetricsAvailable = false;
	const oomUnknown = await runtime.run(snapshot, selection, sandboxContext(testId));
	assert.equal(oomUnknown.execution?.oomKilled, null);
	assert.deepEqual(oomUnknown.execution?.resourceUsage, { cpuUsageMicros: null, memoryPeakBytes: null, oomKillCount: null });
	resourceMetricsAvailable = true;
	simulateOom = true;
	const oomKilled = await runtime.run(snapshot, selection, sandboxContext(testId));
	assert.equal(oomKilled.kind, "failed");
	assert.equal(oomKilled.execution?.oomKilled, true);
	assert.equal(oomKilled.execution?.resourceUsage.oomKillCount, 1);
	simulateOom = false;
	testExitCode = 0;
	cleanupFailed = true;
	const cleanupContext = sandboxContext(testId);
	const leaked = await runtime.run(snapshot, selection, cleanupContext);
	assert.equal(leaked.kind, "failed");
	assert.equal(leaked.execution?.cleanupStatus, "failed");
	assert.deepEqual(leaked.execution?.cleanupErrors, ["container_cleanup"]);
	assert.equal(store.get(cleanupContext.attemptId)?.status, "cleaning");
	assert.equal(store.get(cleanupContext.attemptId)?.outcome, "failed");
	cleanupFailed = false;
	await runtime.reconcile();
	assert.equal(store.get(cleanupContext.attemptId)?.status, "destroyed");
	assert.equal(store.get(cleanupContext.attemptId)?.outcome, "failed");
});

test("Docker 沙箱要求镜像使用固定摘要", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-image-"));
	const store = new SandboxExecutionStore(join(root, "sandbox.sqlite"));
	context.after(async () => {
		store.close();
		await rm(root, { recursive: true, force: true });
	});
	const docker: DockerCommand = async () => dockerResult(0);
	const artifacts = new SandboxArtifactStore(join(root, "artifacts"));
	assert.throws(() => new DockerSandboxRuntime("maven:latest", root, root, docker, store, artifacts), /coding_sandbox_image_must_use_sha256_digest/);
});

test("Docker 沙箱不复制包含私钥的 Maven 元数据", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-secret-"));
	const snapshots = join(root, "snapshots");
	const cache = join(root, "maven-repository");
	const store = new SandboxExecutionStore(join(root, "sandbox.sqlite"));
	const artifacts = new SandboxArtifactStore(join(root, "artifacts"));
	context.after(async () => {
		store.close();
		await rm(root, { recursive: true, force: true });
	});
	const testId = "00000000-0000-4000-8000-000000000002";
	const snapshot = join(snapshots, testId);
	await mkdir(snapshot, { recursive: true });
	await mkdir(cache, { recursive: true });
	await writeFile(join(cache, "module.pom"), "-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----\n");
	const runtime = new DockerSandboxRuntime(image, cache, snapshots, async () => dockerResult(0), store, artifacts);
	await assert.rejects(runtime.run(snapshot, { module: "demo", test: "CounterTest" }, sandboxContext(testId)), /coding_maven_cache_secret_detected/);
	assert.deepEqual(await readdir(snapshots), [testId]);
});

test("重启协调先清理遗留容器，再检查镜像", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-reconcile-"));
	const store = new SandboxExecutionStore(join(root, "sandbox.sqlite"));
	const artifacts = new SandboxArtifactStore(join(root, "artifacts"));
	context.after(async () => {
		store.close();
		await rm(root, { recursive: true, force: true });
	});
	const interrupted = sandboxContext("test-before-restart");
	store.create(interrupted, `pi-agent-test-${interrupted.sandboxId}`, image, "java-maven-v1", 1);
	store.transition(interrupted.attemptId, "running", 2);
	const calls: string[][] = [];
	const docker: DockerCommand = async (args) => {
		calls.push(args);
		if (args[0] === "ps") return dockerResult(0, `${"a".repeat(64)}\n`);
		if (args[0] === "image") return dockerResult(1, "", "image missing");
		return dockerResult(0);
	};
	const runtime = new DockerSandboxRuntime(image, root, join(root, "snapshots"), docker, store, artifacts);
	await assert.rejects(runtime.reconcile(), /coding_sandbox_image_inspect_failed/);
	assert.deepEqual(calls.map(([operation]) => operation), ["ps", "rm", "image"]);
	assert.equal(store.get(interrupted.attemptId)?.status, "destroyed");
	assert.equal(store.get(interrupted.attemptId)?.outcome, "interrupted");
});

function dockerResult(exitCode: number, stdout = "", stderr = ""): Awaited<ReturnType<DockerCommand>> {
	return { exitCode, stdout, stderr, stdoutTruncated: false, stderrTruncated: false, timedOut: false };
}

function sandboxContext(testId: string): SandboxRunContext {
	return {
		attemptId: randomUUID(),
		sandboxId: randomUUID(),
		testId,
		runId: "run-fixture",
		workspaceId: "workspace-fixture",
		baselineCommit: "baseline-fixture",
		workspaceDigest: "approved-digest",
		approvedDigest: "approved-digest",
	};
}
