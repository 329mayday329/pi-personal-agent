// Runs approved Maven tests in disposable, resource-limited Docker containers.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { CodingTestRuntime, MavenSelection, TestResult } from "./coding-tests.ts";
import {
	assertPinnedSandboxImage, containsCredentialText, isSensitiveFileName, javaTestCommand, javaTestContainerArgs,
} from "./sandbox-policy.ts";

const SANDBOX_LABEL = "com.pi.personal-agent.sandbox";
const COMMAND_TIMEOUT_MS = 30_000;
const TEST_TIMEOUT_MS = 180_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_CACHE_FILE_BYTES = 128 * 1024 * 1024;
const MAX_CACHE_BYTES = 1024 * 1024 * 1024;
const MAX_CACHE_FILES = 100_000;
const CACHE_SKIP = new Set([".git", ".env", "settings.xml", "settings-security.xml", ".npmrc"]);

export type DockerCommandResult = { exitCode: number; stdout: string; stderr: string };
export type DockerCommand = (args: string[], timeoutMs: number, maxBuffer: number) => Promise<DockerCommandResult>;

/** Provides fixed Docker execution and restart cleanup for approved Maven tests. */
export class DockerSandboxRuntime implements CodingTestRuntime {
	readonly #image: string;
	readonly #cacheRepository: string;
	readonly #snapshotRoot: string;
	readonly #label: string;
	readonly #docker: DockerCommand;

	constructor(image: string, cacheRepository: string, snapshotRoot: string, docker: DockerCommand) {
		assertPinnedSandboxImage(image);
		this.#image = image;
		this.#cacheRepository = resolve(cacheRepository);
		this.#snapshotRoot = resolve(snapshotRoot);
		this.#label = `${SANDBOX_LABEL}=${createHash("sha256").update(this.#snapshotRoot).digest("hex").slice(0, 24)}`;
		this.#docker = docker;
	}

	async reconcile(): Promise<void> {
		const containers = await this.#docker(["ps", "--all", "--quiet", "--filter", `label=${this.#label}`], COMMAND_TIMEOUT_MS, 64 * 1024);
		requireDockerSuccess(containers, "container_list");
		const ids = containers.stdout.trim().split(/\r?\n/).filter(Boolean);
		if (ids.some((id) => !/^[a-f0-9]{12,64}$/.test(id))) throw new Error("coding_sandbox_invalid_container_id");
		if (ids.length > 0) requireDockerSuccess(await this.#docker(["rm", "--force", ...ids], COMMAND_TIMEOUT_MS, 64 * 1024), "container_cleanup");
		requireDockerSuccess(await this.#docker(["image", "inspect", "--format={{.Id}}", this.#image], COMMAND_TIMEOUT_MS, 64 * 1024), "image_inspect");
	}

	async run(workspaceRoot: string, selection: MavenSelection, testId: string): Promise<TestResult> {
		const containerName = `pi-agent-test-${testId}`;
		const cacheSnapshot = join(this.#snapshotRoot, `${testId}.maven-cache`);
		let created = false;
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
			const result = await this.#docker(
				["exec", "--user=10001:10001", containerName, ...javaTestCommand(selection)], TEST_TIMEOUT_MS, MAX_OUTPUT_BYTES,
			);
			let count = 0;
			const selected = selection.test.split("#", 1)[0]!.split(".").at(-1)!;
			for (const match of result.stdout.matchAll(/Tests run: (\d+), Failures: \d+, Errors: \d+, Skipped: (\d+), Time elapsed: .* -- in ([\w.$]+)/g)) {
				if (match[3]?.split(".").at(-1) === selected) count += Number(match[1]) - Number(match[2]);
			}
			return { kind: result.exitCode !== 0 ? "failed" : count > 0 ? "passed" : "no_tests", count };
		} finally {
			try {
				if (created) requireDockerSuccess(await this.#docker(["rm", "--force", containerName], COMMAND_TIMEOUT_MS, 64 * 1024), "container_cleanup");
			} finally {
				await rm(cacheSnapshot, { recursive: true, force: true });
			}
		}
	}
}

/** Runs the Docker CLI without a shell and bounds captured output. */
export function dockerCommand(args: string[], timeoutMs: number, maxBuffer: number): Promise<DockerCommandResult> {
	return new Promise((resolveOutput, reject) => {
		execFile("docker", args, { env: process.env, windowsHide: true, timeout: timeoutMs, maxBuffer }, (error, stdout, stderr) => {
			if (error === null) resolveOutput({ exitCode: 0, stdout, stderr });
			else if (typeof error.code === "number") resolveOutput({ exitCode: error.code, stdout, stderr });
			else reject(error);
		});
	});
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
