import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { LongTermMemory, memoryDraftOf } from "../src/long-term-memory.ts";

test("removes expired memories from active retrieval and keeps their revision history", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const now = Date.now();
		const expired = memory.add(memoryDraft("过期缓存事实", "缓存策略曾设为 30 秒。", now - 1), now - 10, "测试");
		const active = memory.add(memoryDraft("有效缓存事实", "缓存策略仍设为 60 秒。", now + 60_000), now - 5, "测试");
		const indexVersion = memory.indexVersion();

		const selected = memory.retrieve("repo-research", "project-a", "过期缓存事实");
		assert.equal(selected.some(({ entry }) => entry.id === expired.id), false);
		assert.equal(memory.indexVersion(), indexVersion);
		assert.equal(memory.pruneExpired(now), 1);
		assert.equal(memory.indexVersion(), indexVersion + 1);
		assert.deepEqual(memory.revisions(expired.id)?.map(({ version, expiresAt }) => [version, expiresAt]), [[1, now - 1]]);
		assert.deepEqual(memory.recent().map(({ id }) => id), [active.id]);
		assert.equal(memory.pruneExpired(now), 0);
		assert.equal(memory.pruneExpired(now + 60_000), 1);
		assert.equal(memory.revisions(active.id)?.length, 1);
	} finally {
		database.close();
	}
});

test("validates expiration as an optional millisecond timestamp", () => {
	const draft = {
		kind: "semantic",
		projectId: "project-a",
		taskKind: "repo-research",
		title: "缓存事实",
		content: "缓存 TTL 为 60 秒。",
	};
	assert.equal(memoryDraftOf({ ...draft, expiresAt: 42 })?.expiresAt, 42);
	assert.equal(memoryDraftOf(draft)?.expiresAt, null);
	assert.equal(memoryDraftOf({ ...draft, expiresAt: Number.NaN }), undefined);
});

function memoryDraft(title: string, content: string, expiresAt: number) {
	return {
		kind: "semantic" as const,
		projectId: "project-a",
		taskKind: "repo-research" as const,
		title,
		content,
		source: "测试来源",
		sourceType: "source" as const,
		sourceRef: "memory-expiration.test.ts",
		sourceQuote: content,
		sourceRevision: null,
		expiresAt,
	};
}
