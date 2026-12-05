import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { LongTermMemory, type MemoryDraft } from "../src/long-term-memory.ts";

test("generates and persists a scoped memory index summary", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		memory.add(memoryDraft(null, null, "回答偏好", "先给结论。"), 10, "测试");
		memory.add(memoryDraft("project-a", null, "项目事实", "缓存 TTL 为 60 秒。"), 20, "测试");
		memory.add(memoryDraft("project-a", "repo-research", "当前任务事实", "检索使用 SQLite FTS5。"), 30, "测试");
		memory.add(memoryDraft("project-a", "java-research", "其他任务事实", "Java 使用 Spring。"), 40, "测试");
		memory.add(memoryDraft("project-b", "repo-research", "其他项目事实", "另一个项目使用 Redis。"), 50, "测试");
		const scope = { projectId: "project-a", taskKind: "repo-research" as const };
		const first = memory.summary(scope, 100);

		assert.equal(first.totalCount, 3);
		assert.equal(first.includedCount, 3);
		assert.equal(first.omittedCount, 0);
		assert.deepEqual(first.entries.map(({ title }) => title), ["回答偏好", "当前任务事实", "项目事实"]);
		assert.match(first.text, /当前任务事实/);
		assert.match(first.text, /@v1/);
		assert.deepEqual(memory.summary(scope, 200), first);

		const reopened = new LongTermMemory(database);
		assert.deepEqual(reopened.summary(scope, 300), first);
		reopened.add(memoryDraft("project-a", "repo-research", "新任务事实", "上下文按任务阶段组装。"), 400, "测试");
		const refreshed = reopened.summary(scope, 500);
		assert.equal(refreshed.memoryIndexVersion, first.memoryIndexVersion + 1);
		assert.equal(refreshed.totalCount, 4);
		assert.notEqual(refreshed.generatedAt, first.generatedAt);
	} finally {
		database.close();
	}
});

test("bounds memory excerpts and reports omitted entries", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		for (let index = 0; index < 81; index++) {
			memory.add(memoryDraft("project-a", "repo-research", "事实 " + index, "短内容"), index + 1, "测试");
		}
		memory.add(memoryDraft("project-a", "repo-research", "长内容事实", "内容".repeat(100)), 1_000, "测试");
		const summary = memory.summary({ projectId: "project-a", taskKind: "repo-research" }, 200);
		assert.equal(summary.totalCount, 82);
		assert.equal(summary.includedCount, 80);
		assert.equal(summary.omittedCount, 2);
		assert.equal(summary.entries[0].excerpt.length, 161);
		assert.match(summary.text, /其余 2 条记忆未展开/);
		assert.ok(summary.text.length <= 12_000);
	} finally {
		database.close();
	}
});

function memoryDraft(projectId: string | null, taskKind: MemoryDraft["taskKind"], title: string, content: string): MemoryDraft {
	return {
		kind: projectId === null ? "profile" : "semantic",
		projectId,
		taskKind,
		title,
		content,
		source: "测试来源",
		sourceType: projectId === null ? "user" : "source",
		sourceRef: null,
		sourceQuote: "",
		sourceRevision: null,
	};
}
