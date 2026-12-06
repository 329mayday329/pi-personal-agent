import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CodingWorkspaces, workspaceGit } from "../src/coding-workspace.ts";
import { CODING_DIFF, CODING_PATCH_APPLY, CODING_PATCH_PREVIEW } from "../src/runtime-tools.ts";

const sourcePath = "module/src/main/java/example/Counter.java";
const original = "class Counter { int count() { return 1; } }\r\n";

test("版本化源码快照支持续接且隔离其他工作区和原目录", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "personal-coding-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const source = join(root, "source");
	await mkdir(dirname(join(source, sourcePath)), { recursive: true });
	await writeFile(join(source, sourcePath), original);
	await writeFile(join(source, ".env"), "TEST_FIXTURE=ignored");
	await writeFile(join(source, ".npmrc"), "//registry.npmjs.org/:_authToken=npm_test_fixture");
	const workspaces = new CodingWorkspaces(join(root, "workspaces"), new Map([["shortlink", source], ["other", source]]));
	const workspace = await workspaces.checkout("shortlink");
	assert.ok(workspace);
	assert.equal(workspace.reference.source, "snapshot");
	await assert.rejects(readFile(join(workspace.root, ".env")), { code: "ENOENT" });
	await assert.rejects(readFile(join(workspace.root, ".npmrc")), { code: "ENOENT" });

	const tools = workspace.tools();
	const preview = await tools.invoke(CODING_PATCH_PREVIEW, { path: sourcePath, before: "return 1", after: "return 2" });
	assert.equal(preview.isError, undefined, preview.text);
	const stale = await tools.invoke(CODING_PATCH_PREVIEW, { path: sourcePath, before: "return 1", after: "return 3" });
	assert.equal((await tools.invoke(CODING_PATCH_APPLY, JSON.parse(preview.text))).isError, undefined);
	assert.equal((await tools.invoke(CODING_PATCH_APPLY, JSON.parse(stale.text))).text, "patch_base_mismatch");
	assert.equal(await readFile(join(source, sourcePath), "utf8"), original);
	assert.equal(await readFile(join(workspace.root, sourcePath), "utf8"), original.replace("return 1", "return 2"));
	assert.match((await tools.invoke(CODING_DIFF, {})).text, /\+class Counter .*return 2/);

	const reopened = new CodingWorkspaces(join(root, "workspaces"), new Map([["shortlink", source], ["other", source]]));
	assert.equal((await reopened.checkout("shortlink", workspace.reference.id))?.reference.baseline, workspace.reference.baseline);
	assert.equal(await reopened.checkout("other", workspace.reference.id), undefined);
	const second = await reopened.checkout("shortlink");
	assert.ok(second);
	assert.equal(await second.diff(), "");
	assert.equal(await readFile(join(second.root, sourcePath), "utf8"), original);

	const allocatedId = "00000000-0000-4000-8000-000000000001";
	const allocated = await reopened.checkout("shortlink", allocatedId);
	assert.ok(allocated);
	assert.equal(allocated.reference.id, allocatedId);
	const afterRestart = await new CodingWorkspaces(join(root, "workspaces"), new Map([["shortlink", source]]))
		.checkout("shortlink", allocatedId);
	assert.equal(afterRestart?.reference.baseline, allocated.reference.baseline);
	assert.equal(await reopened.checkout("shortlink", "../../outside"), undefined);
});

test("Git 源从 HEAD 建立隔离基线并拒绝跨目录 Patch", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "personal-git-coding-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const source = join(root, "source");
	await mkdir(dirname(join(source, sourcePath)), { recursive: true });
	await mkdir(join(source, "keys"));
	await writeFile(join(source, sourcePath), original);
	await writeFile(join(source, ".env"), "TEST_FIXTURE=ignored");
	await writeFile(join(source, "keys", "private.pem"), "-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----\n");
	await workspaceGit(source, ["init", "--template="]);
	await workspaceGit(source, ["add", "--", sourcePath, ".env", "keys/private.pem"]);
	await workspaceGit(source, ["commit", "--no-gpg-sign", "-m", "测试基线"]);
	const sourceRevision = (await workspaceGit(source, ["rev-parse", "HEAD"])).trim();
	await writeFile(join(source, sourcePath), "uncommitted");
	const workspaces = new CodingWorkspaces(join(root, "workspaces"), new Map([["shortlink", source]]));
	const workspace = await workspaces.checkout("shortlink");
	assert.ok(workspace);
	assert.equal(workspace.reference.source, "git");
	assert.equal(workspace.reference.sourceRevision, sourceRevision);
	assert.notEqual(workspace.reference.baseline, sourceRevision);
	assert.equal(await readFile(join(workspace.root, sourcePath), "utf8"), original);
	await assert.rejects(readFile(join(workspace.root, ".env")), { code: "ENOENT" });
	await assert.rejects(readFile(join(workspace.root, "keys", "private.pem")), { code: "ENOENT" });
	assert.equal((await workspaceGit(workspace.root, ["rev-list", "--count", "HEAD"])).trim(), "1");
	assert.equal(await workspaceGit(workspace.root, ["remote"]), "");
	const tools = workspace.tools();
	for (const path of ["../" + sourcePath, "module/pom.xml", "module/src/main/java/example/../../Hidden.java"]) {
		assert.equal((await tools.invoke(CODING_PATCH_PREVIEW, { path, before: null, after: "class Hidden {}" })).text, "invalid_source");
	}
	const junction = join(workspace.root, "module", "src", "main", "java", "linked");
	await symlink(dirname(join(source, sourcePath)), junction, "junction");
	assert.equal((await tools.invoke(CODING_PATCH_PREVIEW, {
		path: "module/src/main/java/linked/Counter.java", before: "uncommitted", after: "changed",
	})).text, "invalid_source");
	const newPath = "module/src/main/java/example/Added.java";
	const preview = await tools.invoke(CODING_PATCH_PREVIEW, { path: newPath, before: null, after: "class Added {}\n" });
	assert.equal(preview.isError, undefined, preview.text);
	assert.equal((await tools.invoke(CODING_PATCH_APPLY, JSON.parse(preview.text))).isError, undefined);
	assert.match(await workspace.diff(), /diff --git a\/module\/src\/main\/java\/example\/Added.java/);
});

test("Git 与普通目录均拒绝包含私钥内容的快照", async (t) => {
	for (const kind of ["snapshot", "git"] as const) {
		await t.test(kind, async (t) => {
			const root = await mkdtemp(join(tmpdir(), `personal-secret-${kind}-`));
			t.after(() => rm(root, { recursive: true, force: true }));
			const source = join(root, "source");
			await mkdir(dirname(join(source, sourcePath)), { recursive: true });
			await writeFile(join(source, sourcePath), "-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----\n");
			if (kind === "git") {
				await workspaceGit(source, ["init", "--template="]);
				await workspaceGit(source, ["add", "--", sourcePath]);
				await workspaceGit(source, ["commit", "--no-gpg-sign", "-m", "测试密钥扫描"]);
			}
			const workspaceRoot = join(root, "workspaces");
			const workspaces = new CodingWorkspaces(workspaceRoot, new Map([["shortlink", source]]));
			await assert.rejects(workspaces.checkout("shortlink"), /coding_snapshot_secret_detected:/);
			assert.deepEqual(await readdir(workspaceRoot), []);
		});
	}
});

test("普通目录快照拒绝常见 API Token 格式", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "personal-api-token-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const source = join(root, "source");
	await mkdir(dirname(join(source, sourcePath)), { recursive: true });
	await writeFile(join(source, sourcePath), `class Credentials { String key = "sk-${"a".repeat(32)}"; }\n`);
	const workspaceRoot = join(root, "workspaces");
	const workspaces = new CodingWorkspaces(workspaceRoot, new Map([["shortlink", source]]));
	await assert.rejects(workspaces.checkout("shortlink"), /coding_snapshot_secret_detected:/);
	assert.deepEqual(await readdir(workspaceRoot), []);
});
