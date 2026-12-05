import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { LongTermMemory } from "../src/long-term-memory.ts";

test("preserves memory revision reasons and migrates the current legacy version", async (context) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-revisions-"));
	const database = new DatabaseSync(join(directory, "memory.sqlite"));
	context.after(async () => {
		database.close();
		await rm(directory, { recursive: true, force: true });
	});
	database.exec(`
		CREATE TABLE memories (
			id TEXT PRIMARY KEY, version INTEGER NOT NULL, kind TEXT NOT NULL, project_id TEXT,
			task_kind TEXT, title TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL, updated_at INTEGER NOT NULL
		);
	`);
	database.prepare(`
		INSERT INTO memories (id, version, kind, project_id, task_kind, title, content, source, updated_at)
		VALUES ('legacy', 4, 'project_fact', 'shortlink-main', 'repo-research', '旧事实', '当前内容', 'Cache.ts:4', 40)
	`).run();
	const memory = new LongTermMemory(database);
	assert.deepEqual(memory.revisions("legacy")?.map((revision) => ({ ...revision })), [{
		memoryId: "legacy", version: 4, kind: "semantic", projectId: "shortlink-main", taskKind: "repo-research",
		title: "旧事实", content: "当前内容", source: "Cache.ts:4", sourceType: "source", sourceRef: "Cache.ts:4",
		sourceQuote: "", sourceRevision: null, expiresAt: null, reason: "迁移前版本基线", changedAt: 40,
	}]);
	const revisedDraft = {
		kind: "semantic", projectId: "shortlink-main", taskKind: "repo-research",
		title: "旧事实", content: "修订内容", source: "Cache.ts:5", sourceType: "source" as const,
		sourceRef: "Cache.ts:5", sourceQuote: "修订内容", sourceRevision: "a".repeat(40),
	} as const;
	const updated = memory.update("legacy", 4, revisedDraft, 50, "核对了新源码版本");
	assert.equal(updated?.version, 5);
	assert.deepEqual(memory.revisions("legacy")?.map(({ version, reason }) => [version, reason]), [
		[4, "迁移前版本基线"], [5, "核对了新源码版本"],
	]);
	assert.equal(memory.revisions("legacy")?.[1].sourceRevision, revisedDraft.sourceRevision);
	assert.equal(memory.update("legacy", 4, revisedDraft, 60, "过期编辑"), undefined);
	assert.equal(memory.delete("legacy"), true);
	assert.equal(memory.revisions("legacy"), undefined);
});
