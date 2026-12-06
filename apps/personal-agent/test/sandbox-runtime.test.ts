import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DockerSandboxRuntime, type DockerCommand } from "../src/sandbox-runtime.ts";

const image = `maven:3.9.9-eclipse-temurin-17@sha256:${"a".repeat(64)}`;

test("Docker 沙箱限制权限并只执行获批的 Maven 测试", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-"));
	context.after(() => rm(root, { recursive: true, force: true }));
	const snapshots = join(root, "snapshots");
	const cache = join(root, "maven-repository");
	const testId = "00000000-0000-4000-8000-000000000001";
	const snapshot = join(snapshots, testId);
	await mkdir(join(snapshot, "module/src/test/java/example"), { recursive: true });
	await mkdir(join(cache, "org/example"), { recursive: true });
	await writeFile(join(snapshot, "module/src/test/java/example/CounterTest.java"), "class CounterTest {}\n");
	await writeFile(join(cache, "org/example/demo.pom"), "<project/>\n");
	const calls: { args: string[]; timeoutMs: number; maxBuffer: number }[] = [];
	let testExitCode = 0;
	const docker: DockerCommand = async (args, timeoutMs, maxBuffer) => {
		calls.push({ args, timeoutMs, maxBuffer });
		if (args[0] === "exec" && args.includes("mvn")) {
			return {
				exitCode: testExitCode,
				stdout: "Tests run: 2, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.02 s -- in example.CounterTest\n",
				stderr: "",
			};
		}
		if (args[0] === "ps") return { exitCode: 0, stdout: `${"a".repeat(64)}\n`, stderr: "" };
		return { exitCode: 0, stdout: "container-id\n", stderr: "" };
	};
	const runtime = new DockerSandboxRuntime(image, cache, snapshots, docker);
	await runtime.reconcile();
	assert.deepEqual(await runtime.run(snapshot, { module: "demo", test: "example.CounterTest#counts" }, testId), {
		kind: "passed", count: 2,
	});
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
	assert.equal(calls.some(({ args }) => args[0] === "cp" && args[2] === `pi-agent-test-${testId}:/workspace/`), true);
	assert.equal(calls.some(({ args }) => args[0] === "cp" && args[2] === `pi-agent-test-${testId}:/maven-cache/`), true);
	assert.equal(calls.some(({ args }) => args[0] === "rm" && args[2] === `pi-agent-test-${testId}`), true);
	testExitCode = 1;
	assert.deepEqual(await runtime.run(snapshot, { module: "demo", test: "example.CounterTest#counts" }, testId), {
		kind: "failed", count: 2,
	});
});

test("Docker 沙箱要求镜像使用固定摘要", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-image-"));
	context.after(() => rm(root, { recursive: true, force: true }));
	const docker: DockerCommand = async () => ({ exitCode: 0, stdout: "", stderr: "" });
	assert.throws(() => new DockerSandboxRuntime("maven:latest", root, root, docker), /coding_sandbox_image_must_use_sha256_digest/);
});

test("Docker 沙箱不复制包含私钥的 Maven 元数据", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-secret-"));
	context.after(() => rm(root, { recursive: true, force: true }));
	const snapshots = join(root, "snapshots");
	const cache = join(root, "maven-repository");
	const testId = "00000000-0000-4000-8000-000000000002";
	const snapshot = join(snapshots, testId);
	await mkdir(snapshot, { recursive: true });
	await mkdir(cache, { recursive: true });
	await writeFile(join(cache, "module.pom"), "-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----\n");
	const runtime = new DockerSandboxRuntime(image, cache, snapshots, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
	await assert.rejects(runtime.run(snapshot, { module: "demo", test: "CounterTest" }, testId), /coding_maven_cache_secret_detected/);
	assert.deepEqual(await readdir(snapshots), [testId]);
});

test("重启协调先清理遗留容器，再检查镜像", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-reconcile-"));
	context.after(() => rm(root, { recursive: true, force: true }));
	const calls: string[][] = [];
	const docker: DockerCommand = async (args) => {
		calls.push(args);
		if (args[0] === "ps") return { exitCode: 0, stdout: `${"a".repeat(64)}\n`, stderr: "" };
		if (args[0] === "image") return { exitCode: 1, stdout: "", stderr: "image missing" };
		return { exitCode: 0, stdout: "", stderr: "" };
	};
	const runtime = new DockerSandboxRuntime(image, root, join(root, "snapshots"), docker);
	await assert.rejects(runtime.reconcile(), /coding_sandbox_image_inspect_failed/);
	assert.deepEqual(calls.map(([operation]) => operation), ["ps", "rm", "image"]);
});
