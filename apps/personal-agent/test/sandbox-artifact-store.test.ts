import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SandboxArtifactStore } from "../src/sandbox-artifact-store.ts";

test("只持久化安全的 Surefire 报告，并在写入前脱敏凭证", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-artifacts-"));
	context.after(() => rm(root, { recursive: true, force: true }));
	const store = new SandboxArtifactStore(join(root, "artifacts"));

	const references = await store.save("attempt-1", [{
		name: "report-0.xml",
		content: "<testsuite>ghp_abcdefghijklmnopqrstuvwxyz123456</testsuite>\n",
	}]);
	assert.equal(references.length, 1);
	assert.match(references[0]!, /^attempt-1\/[a-f0-9]{64}-report-0\.xml$/);
	const stored = await readFile(join(root, "artifacts", references[0]!), "utf8");
	assert.match(stored, /\[REDACTED\]/);
	assert.doesNotMatch(stored, /ghp_/);
});

test("拒绝尝试编号路径穿越和符号链接产物", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-artifact-path-"));
	context.after(() => rm(root, { recursive: true, force: true }));
	const store = new SandboxArtifactStore(join(root, "artifacts"));
	await assert.rejects(store.save("../escape", [{ name: "report-0.xml", content: "<testsuite/>" }]), /coding_sandbox_artifact_invalid_attempt/);
	await assert.rejects(store.save("attempt-2", [{ name: "../escape.xml", content: "<testsuite/>" }]), /coding_sandbox_artifact_path_rejected/);
	const outside = join(root, "outside-reports");
	await mkdir(outside);
	const link = join(root, "artifact-link");
	try {
		await symlink(outside, link, "junction");
	} catch (error) {
		if (error !== null && typeof error === "object" && "code" in error &&
			(error.code === "EPERM" || error.code === "EACCES" || error.code === "UNKNOWN")) {
			context.skip("filesystem does not permit creating a test symlink");
			return;
		}
		throw error;
	}
	await assert.rejects(new SandboxArtifactStore(link).save("attempt-3", [{
		name: "report-0.xml",
		content: "<testsuite/>\n",
	}]), /coding_sandbox_artifact_invalid_root/);
});

test("拒绝非报告文件和超限报告", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-sandbox-artifact-limit-"));
	context.after(() => rm(root, { recursive: true, force: true }));
	const store = new SandboxArtifactStore(join(root, "artifacts"));
	await assert.rejects(store.save("attempt-4", [{ name: "unexpected.txt", content: "not a report" }]), /coding_sandbox_artifact_path_rejected/);
	await assert.rejects(store.save("attempt-5", [{ name: "report-0.xml", content: "x".repeat(2 * 1024 * 1024 + 1) }]), /coding_sandbox_artifact_size_limit/);
});
