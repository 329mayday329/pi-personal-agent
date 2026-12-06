// Runs approved Maven tests in disposable, resource-limited Docker containers.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import type { CodingTestRuntime, MavenSelection, TestResult } from "./coding-tests.ts";
import {
	assertPinnedSandboxImage, containsCredentialText, isSensitiveFileName, javaTestCommand, javaTestContainerArgs,
	JAVA_TEST_POLICY_VERSION,
} from "./sandbox-policy.ts";
import {
	collectMavenTestCounts, collectSandboxOutput, parseSandboxResourceUsage, sandboxResourceUsageSince,
	type SandboxExecution, type SandboxResourceUsage, type SandboxRunContext,
} from "./sandbox-result.ts";
import { SandboxExecutionStore } from "./sandbox-execution-store.ts";
import { MAX_SANDBOX_ARTIFACT_FILE_BYTES, SandboxArtifactStore } from "./sandbox-artifact-store.ts";

const SANDBOX_LABEL = "com.pi.personal-agent.sandbox";
const COMMAND_TIMEOUT_MS = 30_000;
const TEST_TIMEOUT_MS = 180_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_CACHE_FILE_BYTES = 128 * 1024 * 1024;
const MAX_CACHE_BYTES = 1024 * 1024 * 1024;
const MAX_CACHE_FILES = 100_000;
const MAX_REPORT_FILES = 20;
const CACHE_SKIP = new Set([".git", ".env", "settings.xml", "settings-security.xml", ".npmrc"]);

export type DockerCommandResult = {
	exitCode: number;
	stdout: string;
	stderr: string;
	stdoutTruncated: boolean;
	stderrTruncated: boolean;
	timedOut: boolean;
};
export type DockerCommand = (args: string[], timeoutMs: number, maxBuffer: number) => Promise<DockerCommandResult>;
type CapturedOutput = { chunks: Buffer[]; bytes: number; truncated: boolean };

/** Provides fixed Docker execution and restart cleanup for approved Maven tests. */
export class DockerSandboxRuntime implements CodingTestRuntime {
	readonly #image: string;
	readonly #cacheRepository: string;
	readonly #snapshotRoot: string;
	readonly #label: string;
	readonly #docker: DockerCommand;
	readonly #store: SandboxExecutionStore;
	readonly #artifacts: SandboxArtifactStore;

	constructor(
		image: string, cacheRepository: string, snapshotRoot: string, docker: DockerCommand,
		store: SandboxExecutionStore, artifacts: SandboxArtifactStore,
	) {
		assertPinnedSandboxImage(image);
		this.#image = image;
		this.#cacheRepository = resolve(cacheRepository);
		this.#snapshotRoot = resolve(snapshotRoot);
		this.#label = `${SANDBOX_LABEL}=${createHash("sha256").update(this.#snapshotRoot).digest("hex").slice(0, 24)}`;
		this.#docker = docker;
		this.#store = store;
		this.#artifacts = artifacts;
	}

	async reconcile(): Promise<void> {
		const containers = await this.#docker(["ps", "--all", "--quiet", "--filter", `label=${this.#label}`], COMMAND_TIMEOUT_MS, 64 * 1024);
		requireDockerSuccess(containers, "container_list");
		if (containers.stdoutTruncated) throw new Error("coding_sandbox_container_list_truncated");
		const ids = containers.stdout.trim().split(/\r?\n/).filter(Boolean);
		if (ids.some((id) => !/^[a-f0-9]{12,64}$/.test(id))) throw new Error("coding_sandbox_invalid_container_id");
		if (ids.length > 0) requireDockerSuccess(await this.#docker(["rm", "--force", ...ids], COMMAND_TIMEOUT_MS, 64 * 1024), "container_cleanup");
		this.#store.reconcile(Date.now());
		requireDockerSuccess(await this.#docker(["image", "inspect", "--format={{.Id}}", this.#image], COMMAND_TIMEOUT_MS, 64 * 1024), "image_inspect");
	}

	async run(workspaceRoot: string, selection: MavenSelection, context: SandboxRunContext): Promise<TestResult> {
		const containerName = `pi-agent-test-${context.sandboxId}`;
		const cacheSnapshot = join(this.#snapshotRoot, `${context.attemptId}.maven-cache`);
		let created = false;
		let cleanupStatus: SandboxExecution["cleanupStatus"] = "succeeded";
		const cleanupErrors: SandboxExecution["cleanupErrors"] = [];
		let testResult: TestResult = { kind: "failed", count: 0 };
		let execution: SandboxExecution = {
			...context,
			imageDigest: this.#image,
			policyVersion: JAVA_TEST_POLICY_VERSION,
			commandProfile: "java-maven-test",
			exitCode: null,
			elapsedMs: 0,
			timedOut: false,
			oomKilled: null,
			resourceUsage: { cpuUsageMicros: null, memoryPeakBytes: null, oomKillCount: null },
			counts: { count: 0, testsRun: 0, failures: 0, errors: 0, skipped: 0 },
			stdout: "",
			stderr: "",
			stdoutTruncated: false,
			stderrTruncated: false,
			artifactReferences: [],
			artifactCollectionWarning: null,
			cleanupStatus: "succeeded",
			cleanupErrors: [],
		};
		this.#store.create(context, containerName, this.#image, JAVA_TEST_POLICY_VERSION, Date.now());
		this.#store.transition(context.attemptId, "preparing", Date.now());
		try {
			await copyMavenCache(this.#cacheRepository, cacheSnapshot);
			requireDockerSuccess(await this.#docker(
			javaTestContainerArgs(this.#image, containerName, this.#label), COMMAND_TIMEOUT_MS, MAX_OUTPUT_BYTES,
			), "container_create");
			created = true;
			requireDockerSuccess(await this.#docker(["start", containerName], COMMAND_TIMEOUT_MS, MAX_OUTPUT_BYTES), "container_start");
			await copyIntoContainer(this.#docker, workspaceRoot, containerName, "/workspace");
			await copyIntoContainer(this.#docker, cacheSnapshot, containerName, "/maven-cache");
			requireDockerSuccess(await this.#docker(
				["exec", "--user=0:0", containerName, "chown", "-R", "10001:10001", "/workspace", "/maven-cache"],
				COMMAND_TIMEOUT_MS, MAX_OUTPUT_BYTES,
			), "snapshot_permissions");
			this.#store.transition(context.attemptId, "ready", Date.now());
			this.#store.transition(context.attemptId, "running", Date.now());
			const resourcesBefore = await this.#resourceUsage(containerName);
			const startedAt = performance.now();
			const result = await this.#docker(
				["exec", "--user=10001:10001", containerName, ...javaTestCommand(selection)], TEST_TIMEOUT_MS, MAX_OUTPUT_BYTES,
			);
			const elapsedMs = Math.round(performance.now() - startedAt);
			const resourcesAfter = await this.#resourceUsage(containerName);
			const resourceUsage = sandboxResourceUsageSince(resourcesBefore, resourcesAfter);
			const counts = collectMavenTestCounts(result.stdout, selection);
			const output = collectSandboxOutput(result.stdout, result.stderr, result.stdoutTruncated, result.stderrTruncated);
			const artifacts = await this.#collectArtifacts(containerName, selection, context.attemptId);
			const oomKilled = resourceUsage.oomKillCount === null ? null : resourceUsage.oomKillCount > 0;
			const kind = result.timedOut || result.exitCode !== 0 || oomKilled === true || counts.failures > 0 || counts.errors > 0
				? "failed"
				: counts.count > 0 ? "passed" : "no_tests";
			testResult = { kind, count: counts.count };
			execution = {
				...context,
				imageDigest: this.#image,
				policyVersion: JAVA_TEST_POLICY_VERSION,
				commandProfile: "java-maven-test",
				exitCode: result.exitCode,
				elapsedMs,
				timedOut: result.timedOut,
				oomKilled,
				resourceUsage,
				counts,
				...output,
				artifactReferences: artifacts.references,
				artifactCollectionWarning: artifacts.warning,
				cleanupStatus: "succeeded",
				cleanupErrors: [],
			};
			this.#store.transition(context.attemptId, result.timedOut ? "timed_out" : kind === "failed" ? "failed" : "succeeded",
				Date.now(), kind, execution);
		} catch (error) {
			this.#store.transition(context.attemptId, "failed", Date.now(), "failed", execution);
			throw error;
		} finally {
			try {
				if (created) requireDockerSuccess(await this.#docker(["rm", "--force", containerName], COMMAND_TIMEOUT_MS, 64 * 1024), "container_cleanup");
			} catch {
				cleanupStatus = "failed";
				cleanupErrors.push("container_cleanup");
			}
			try {
				await rm(cacheSnapshot, { recursive: true, force: true });
			} catch {
				cleanupStatus = "failed";
				cleanupErrors.push("cache_snapshot_cleanup");
			}
			execution = { ...execution, cleanupStatus, cleanupErrors };
			if (cleanupStatus === "failed") testResult = { ...testResult, kind: "failed" };
			this.#store.transition(context.attemptId, "cleaning", Date.now(), testResult.kind, execution);
			if (cleanupStatus === "succeeded") {
				this.#store.transition(context.attemptId, "destroyed", Date.now(), testResult.kind, execution);
			}
		}
		return { ...testResult, execution };
	}

	async #collectArtifacts(
		containerName: string, selection: MavenSelection, attemptId: string,
	): Promise<{ references: string[]; warning: string | null }> {
		try {
			const testClass = selection.test.split("#", 1)[0]!;
			const discovery = await this.#docker([
				"exec", "--user=10001:10001", containerName, "find", "/workspace", "-type", "f", "-path",
				`*/target/surefire-reports/TEST-${testClass}.xml`, "-print",
			], COMMAND_TIMEOUT_MS, 64 * 1024);
			if (discovery.exitCode !== 0 || discovery.timedOut || discovery.stdoutTruncated) {
				return { references: [], warning: "report_discovery_failed" };
			}
			const paths = discovery.stdout.split(/\r?\n/).filter(Boolean);
			if (paths.some((path) => !isSelectedSurefireReport(path, testClass))) {
				return { references: [], warning: "report_path_rejected" };
			}
			if (paths.length > MAX_REPORT_FILES) return { references: [], warning: "report_limit_exceeded" };
			const reports: { name: string; content: string }[] = [];
			for (const [index, path] of paths.entries()) {
				const report = await this.#docker(
					["exec", "--user=10001:10001", containerName, "head", "-c", String(MAX_SANDBOX_ARTIFACT_FILE_BYTES + 1), "--", path],
					COMMAND_TIMEOUT_MS, MAX_SANDBOX_ARTIFACT_FILE_BYTES + 1,
				);
				if (report.exitCode !== 0 || report.timedOut) {
					return { references: [], warning: "report_read_failed" };
				}
				if (report.stdoutTruncated || Buffer.byteLength(report.stdout) > MAX_SANDBOX_ARTIFACT_FILE_BYTES) {
					return { references: [], warning: "report_size_limit_exceeded" };
				}
				reports.push({ name: `report-${index}.xml`, content: report.stdout });
			}
			return { references: await this.#artifacts.save(attemptId, reports), warning: null };
		} catch {
			return { references: [], warning: "report_collection_failed" };
		}
	}

	async #resourceUsage(containerName: string): Promise<SandboxResourceUsage | undefined> {
		try {
			const result = await this.#docker([
				"exec", "--user=0:0", containerName, "/bin/sh", "-c",
				"echo cpu.stat; /bin/cat /sys/fs/cgroup/cpu.stat; echo memory.peak; /bin/cat /sys/fs/cgroup/memory.peak; " +
					"echo memory.events; /bin/cat /sys/fs/cgroup/memory.events",
			], COMMAND_TIMEOUT_MS, 64 * 1024);
			return result.timedOut || result.stdoutTruncated ? undefined : parseSandboxResourceUsage(result.stdout);
		} catch {
			return undefined;
		}
	}
}

function isSelectedSurefireReport(path: string, testClass: string): boolean {
	const prefix = "/workspace/";
	const suffix = `/target/surefire-reports/TEST-${testClass}.xml`;
	if (!path.startsWith(prefix) || !path.endsWith(suffix)) return false;
	const modulePath = path.slice(prefix.length, path.length - suffix.length);
	return modulePath === "" || modulePath.split("/").every((segment) =>
		segment !== "" && segment !== "." && segment !== ".." && /^[A-Za-z0-9_.-]+$/.test(segment));
}

/** Runs the Docker CLI without a shell and bounds captured output. */
export function dockerCommand(args: string[], timeoutMs: number, maxBuffer: number): Promise<DockerCommandResult> {
	return new Promise((resolveOutput, reject) => {
		const child = spawn("docker", args, { env: process.env, windowsHide: true });
		const stdout: CapturedOutput = { chunks: [], bytes: 0, truncated: false };
		const stderr: CapturedOutput = { chunks: [], bytes: 0, truncated: false };
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill();
		}, timeoutMs);
		child.stdout.on("data", (chunk: Buffer) => captureChunk(stdout, chunk, maxBuffer));
		child.stderr.on("data", (chunk: Buffer) => captureChunk(stderr, chunk, maxBuffer));
		child.once("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.once("close", (exitCode) => {
			clearTimeout(timer);
			resolveOutput({
				exitCode: timedOut ? 124 : exitCode ?? 1,
				stdout: Buffer.concat(stdout.chunks, stdout.bytes).toString("utf8"),
				stderr: Buffer.concat(stderr.chunks, stderr.bytes).toString("utf8"),
				stdoutTruncated: stdout.truncated,
				stderrTruncated: stderr.truncated,
				timedOut,
			});
		});
	});
}

function captureChunk(output: CapturedOutput, chunk: Buffer, maxBuffer: number): void {
	const remaining = maxBuffer - output.bytes;
	if (remaining === 0) {
		output.truncated = true;
		return;
	}
	const captured = chunk.subarray(0, remaining);
	output.chunks.push(captured);
	output.bytes += captured.byteLength;
	if (captured.byteLength < chunk.byteLength) output.truncated = true;
}

function requireDockerSuccess(result: DockerCommandResult, operation: string): void {
	if (result.exitCode !== 0) throw new Error(`coding_sandbox_${operation}_failed`);
}

async function copyIntoContainer(docker: DockerCommand, source: string, containerName: string, target: string): Promise<void> {
	const path = `${resolve(source)}${sep}.`;
	requireDockerSuccess(await docker(["cp", path, `${containerName}:${target}/`], COMMAND_TIMEOUT_MS, MAX_OUTPUT_BYTES), "snapshot_copy");
}

async function copyMavenCache(source: string, target: string): Promise<void> {
	await mkdir(target, { mode: 0o700 });
	const directories = [""];
	let fileCount = 0;
	let bytes = 0;
	while (directories.length > 0) {
		const directory = directories.pop()!;
		for (const entry of await readdir(join(source, directory), { withFileTypes: true })) {
			if (CACHE_SKIP.has(entry.name.toLowerCase()) || isSensitiveFileName(entry.name)) continue;
			const path = join(directory, entry.name);
			if (entry.isDirectory()) {
				await mkdir(join(target, path));
				directories.push(path);
			} else if (entry.isFile()) {
				const info = await lstat(join(source, path));
				if (!info.isFile()) continue;
				if (fileCount === MAX_CACHE_FILES || info.size > MAX_CACHE_FILE_BYTES || bytes + info.size > MAX_CACHE_BYTES) {
					throw new Error("coding_maven_cache_limit");
				}
				const targetPath = join(target, path);
				await copyFile(join(source, path), targetPath);
				if (/\.(?:pom|xml|properties|json|txt|sha1|md5)$/i.test(entry.name)) {
					const contents = await readFile(targetPath);
					if (containsCredentialText(contents)) {
						throw new Error(`coding_maven_cache_secret_detected:${path}`);
					}
				}
				bytes += info.size;
				fileCount++;
			}
		}
	}
}
