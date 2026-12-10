// Verifies scoped full-text memory recall and index maintenance.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TaskKind } from "../src/context-engine.ts";
import { LongTermMemory, type MemoryDraft } from "../src/long-term-memory.ts";

test("retrieves older scoped memories through FTS5 and excludes other scopes", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const relevant = memory.add(memoryDraft("alpha", "repo-research", "项目缓存", "Redis 缓存策略采用固定 TTL，过期后回源数据库。"), 1, "测试");
		const stronger = memory.add(memoryDraft("alpha", "repo-research", "相关事实", "Redis 缓存策略采用固定 TTL。"), 2, "测试");
		const weaker = memory.add(memoryDraft("alpha", "repo-research", "相关事实补充", "TTL 用于控制缓存有效时间。"), 3, "测试");
		for (let index = 0; index < 65; index++) {
			memory.add(memoryDraft("alpha", "repo-research", `无关项目事实 ${index}`, `与缓存无关的项目事实 ${index}`), index + 4, "测试");
		}
		memory.add(memoryDraft("beta", "repo-research", "其他项目缓存", "Redis 缓存策略采用固定 TTL。"), 100, "测试");
		memory.add(memoryDraft("alpha", "java-research", "其他任务缓存", "Redis 缓存策略采用固定 TTL。"), 101, "测试");

		const selected = memory.retrieve("repo-research", "alpha", "缓存策略 TTL");
		const recalled = selected.find(({ entry }) => entry.id === relevant.id);
		assert.ok(recalled);
		assert.ok(recalled.reasons.includes("full_text_match"));
		const strongerIndex = selected.findIndex(({ entry }) => entry.id === stronger.id);
		const weakerIndex = selected.findIndex(({ entry }) => entry.id === weaker.id);
		assert.notEqual(strongerIndex, -1);
		assert.notEqual(weakerIndex, -1);
		assert.ok(strongerIndex < weakerIndex);
		assert.equal(selected.some(({ entry }) => entry.title === "其他项目缓存"), false);
		assert.equal(selected.some(({ entry }) => entry.title === "其他任务缓存"), false);
	} finally {
		database.close();
	}
});

test("rebuilds FTS5 from existing memory rows during migration", () => {
	const database = new DatabaseSync(":memory:");
	try {
		database.exec(`
			CREATE TABLE memories (
				id TEXT PRIMARY KEY, version INTEGER NOT NULL, kind TEXT NOT NULL, project_id TEXT,
				task_kind TEXT, title TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL,
				source_type TEXT NOT NULL, source_ref TEXT, source_quote TEXT NOT NULL, source_revision TEXT, updated_at INTEGER NOT NULL
			);
			INSERT INTO memories VALUES (
				'legacy', 1, 'semantic', 'alpha', 'repo-research', '旧缓存记忆',
				'Redis 缓存策略采用固定 TTL。', 'Cache.ts', 'source', 'Cache.ts', 'Redis TTL', NULL, 1
			);
		`);
		const memory = new LongTermMemory(database);
		const selected = memory.retrieve("repo-research", "alpha", "缓存策略 TTL");
		assert.equal(selected[0].entry.id, "legacy");
		assert.ok(selected[0].reasons.includes("full_text_match"));
	} finally {
		database.close();
	}
});

test("updates and deletes the full-text index with memory revisions", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const entry = memory.add(memoryDraft("alpha", "repo-research", "缓存策略", "Redis 缓存策略采用固定 TTL。"), 1, "测试");
		assert.ok(memory.retrieve("repo-research", "alpha", "缓存策略 TTL")[0].reasons.includes("full_text_match"));

		const updated = memory.update(entry.id, entry.version,
			memoryDraft("alpha", "repo-research", "消息队列", "Kafka 消费偏移由消费者组提交。"), 2, "更新");
		assert.ok(updated);
		assert.equal(memory.retrieve("repo-research", "alpha", "缓存策略 TTL")
			.some(({ entry: candidate, reasons }) => candidate.id === entry.id && reasons.includes("full_text_match")), false);
		assert.ok(memory.retrieve("repo-research", "alpha", "Kafka 消费偏移")[0].reasons.includes("full_text_match"));
		assert.equal(memory.delete(entry.id), true);
		assert.equal(memory.retrieve("repo-research", "alpha", "Kafka 消费偏移")
			.some(({ entry: candidate, reasons }) => candidate.id === entry.id && reasons.includes("full_text_match")), false);
	} finally {
		database.close();
	}
});

test("persists the memory index version and resolves checkpoint references only while current", async (context) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-index-version-"));
	context.after(() => rm(directory, { recursive: true, force: true }));
	let database = new DatabaseSync(join(directory, "memory.sqlite"));
	try {
		const memory = new LongTermMemory(database);
		const initialVersion = memory.indexVersion();
		const entry = memory.add(memoryDraft("alpha", "repo-research", "缓存策略", "Redis TTL 为 30 秒。"), 1, "测试");
		assert.equal(memory.indexVersion(), initialVersion + 1);
		assert.deepEqual(memory.resolveCurrent([{ id: entry.id, version: entry.version }])?.map(({ id, version, content }) =>
			[id, version, content]), [[entry.id, entry.version, entry.content]]);

		const updated = memory.update(entry.id, entry.version,
			memoryDraft("alpha", "repo-research", "缓存策略", "Redis TTL 为 60 秒。"), 2, "测试更新");
		assert.ok(updated);
		assert.equal(memory.indexVersion(), initialVersion + 2);
		assert.equal(memory.resolveCurrent([{ id: entry.id, version: entry.version }]), undefined);
		assert.deepEqual(memory.resolveCurrent([{ id: updated.id, version: updated.version }])?.map(({ id, version, content }) =>
			[id, version, content]), [[updated.id, updated.version, updated.content]]);

		database.close();
		database = new DatabaseSync(join(directory, "memory.sqlite"));
		const reopened = new LongTermMemory(database);
		assert.equal(reopened.indexVersion(), initialVersion + 2);
		assert.equal(reopened.resolveCurrent([{ id: updated.id, version: updated.version }])?.[0]?.content, "Redis TTL 为 60 秒。");
		assert.equal(reopened.delete(entry.id), true);
		assert.equal(reopened.indexVersion(), initialVersion + 3);
		assert.equal(reopened.resolveCurrent([{ id: updated.id, version: updated.version }]), undefined);
	} finally {
		database.close();
	}
});

test("uses MMR to place a distinct relevant memory ahead of near duplicates", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const first = memory.add(memoryDraft("alpha", "repo-research", "Redis 缓存 TTL", "Redis 缓存策略采用 TTL 过期，失效后回源数据库。"), 1, "测试");
		memory.add(memoryDraft("alpha", "repo-research", "Redis 缓存 TTL 实现", "Redis 缓存策略采用 TTL 过期，失效后回源数据库并记录命中。"), 2, "测试");
		const distinct = memory.add(memoryDraft("alpha", "repo-research", "Kafka 消费", "Kafka consumer architecture uses group offsets and coordinator rebalancing."), 3, "测试");

		const selected = memory.retrieve("repo-research", "alpha", "Redis 缓存 TTL architecture");
		assert.equal(selected[0].entry.id, first.id);
		assert.equal(selected[1].entry.id, distinct.id);
	} finally {
		database.close();
	}
});

test("fits relevant memories within the configured token budget", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const oversized = memory.add(memoryDraft("alpha", "repo-research", "缓存策略 TTL 详细说明", "缓存策略 TTL ".repeat(180)), 1, "测试");
		const compact = memory.add(memoryDraft("alpha", "repo-research", "缓存策略 TTL", "Redis TTL"), 2, "测试");

		const selected = memory.retrieve("repo-research", "alpha", "缓存策略 TTL", { maxTokens: 40 });
		assert.equal(selected.some(({ entry }) => entry.id === oversized.id), false);
		assert.equal(selected.some(({ entry }) => entry.id === compact.id), true);
		assert.deepEqual(memory.retrieve("repo-research", "alpha", "缓存策略 TTL", { maxTokens: 0 }), []);
		assert.equal(memory.retrieve("repo-research", "alpha", "缓存策略 TTL", { limit: 1 }).length, 1);
	} finally {
		database.close();
	}
});

test("retrieves across task and project scopes only when requested", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const sameProject = memory.add(memoryDraft("alpha", "java-research", "Redis 缓存", "Redis 缓存策略来自 Java 研究。"), 1, "测试");
		const otherProject = memory.add(memoryDraft("beta", "java-research", "Redis 缓存", "Redis 缓存策略来自其他项目。"), 2, "测试");

		const projectResults = memory.retrieve("repo-research", "alpha", "Redis 缓存", { memoryScope: "project" });
		assert.equal(projectResults.some(({ entry }) => entry.id === sameProject.id), true);
		assert.equal(projectResults.some(({ entry }) => entry.id === otherProject.id), false);
		const allResults = memory.retrieve("repo-research", "alpha", "Redis 缓存", { memoryScope: "all" });
		assert.equal(allResults.some(({ entry }) => entry.id === otherProject.id), true);
	} finally {
		database.close();
	}
});

test("limits fast profile retrieval to profile memories", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		memory.add({ ...memoryDraft("alpha", "repo-research", "缓存偏好", "Redis 缓存优先解释架构。"), kind: "profile" }, 1, "测试");
		const fact = memory.add(memoryDraft("alpha", "repo-research", "缓存事实", "Redis 缓存策略采用固定 TTL。"), 2, "测试");

		const selected = memory.retrieve("repo-research", "alpha", "Redis 缓存", {
			memoryScope: "task", memoryKind: "profile", candidateLimit: 20, mmrLambda: 1,
		});
		assert.ok(selected.length > 0);
		assert.equal(selected.every(({ entry }) => entry.kind === "profile"), true);
		const general = memory.retrieve("repo-research", "alpha", "Redis 缓存", {
			memoryScope: "task", candidateLimit: 20, mmrLambda: 1,
		});
		assert.equal(general.some(({ entry }) => entry.id === fact.id), true);
	} finally {
		database.close();
	}
});

test("retrieves Profile memories across task kinds without crossing project scopes", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const conversationProfile = memory.add({
			...memoryDraft("persona-a", "conversation", "每日 AI 关注偏好", "关注开源 AI Agent 项目。"), kind: "profile",
		}, 1, "测试");
		const legacyProfile = memory.add({
			...memoryDraft("persona-a", "conversation", "跨任务历史偏好", "优先查看 Agent 架构。"), kind: "profile", taskKind: null,
		}, 2, "测试");
		const otherPersonaProfile = memory.add({
			...memoryDraft("persona-b", "conversation", "每日 AI 关注偏好", "关注另一 Persona 的关注主题。"), kind: "profile",
		}, 3, "测试");
		const dailyProfile = memory.add({
			...memoryDraft("persona-a", "daily-intelligence", "会话关注偏好", "偏好先看项目整体架构。"), kind: "profile",
		}, 4, "测试");

		const dailyResults = memory.retrieve("daily-intelligence", "persona-a", "关注 AI Agent 项目", {
			memoryScope: "task", memoryKind: "profile", candidateLimit: 20, mmrLambda: 1,
		});
		assert.equal(dailyResults.some(({ entry }) => entry.id === conversationProfile.id), true);
		assert.equal(dailyResults.some(({ entry }) => entry.id === legacyProfile.id), true);
		assert.equal(dailyResults.some(({ entry }) => entry.id === otherPersonaProfile.id), false);
		assert.equal(memory.hasMemories("daily-intelligence", "persona-a", "task", "profile"), true);

		const conversationResults = memory.retrieve("conversation", "persona-a", "整体架构", {
			memoryScope: "task", memoryKind: "profile", candidateLimit: 20, mmrLambda: 1,
		});
		assert.equal(conversationResults.some(({ entry }) => entry.id === dailyProfile.id), true);
	} finally {
		database.close();
	}
});

test("keeps same-task project isolation and non-Profile task-kind filters", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const sameTaskOtherProject = memory.add({
			...memoryDraft("project-b", "conversation", "项目隔离 marker", "项目隔离 marker 内容。"), kind: "profile",
		}, 1, "测试");
		const kinds = ["semantic", "episodic", "procedural"] as const;
		const entries = new Map<typeof kinds[number], { current: string; otherTask: string; legacy: string }>();
		for (const kind of kinds) {
			const current = memory.add({
				...memoryDraft("project-a", "daily-intelligence", `${kind} sharedscope marker`, `${kind} sharedscope marker 当前任务。`), kind,
			}, 2, "测试");
			const otherTask = memory.add({
				...memoryDraft("project-a", "conversation", `${kind} sharedscope marker`, `${kind} sharedscope marker 其他任务。`), kind,
			}, 3, "测试");
			const legacy = memory.add({
				...memoryDraft("project-a", "conversation", `${kind} sharedscope marker`, `${kind} sharedscope marker 历史兼容。`), kind, taskKind: null,
			}, 4, "测试");
			entries.set(kind, { current: current.id, otherTask: otherTask.id, legacy: legacy.id });
		}

		const profileResults = memory.retrieve("conversation", "project-a", "项目隔离 marker", {
			memoryScope: "task", memoryKind: "profile", candidateLimit: 20,
		});
		assert.equal(profileResults.some(({ entry }) => entry.id === sameTaskOtherProject.id), false);
		for (const kind of kinds) {
			const selected = memory.retrieve("daily-intelligence", "project-a", `${kind} sharedscope marker`, {
				memoryScope: "task", memoryKind: kind, candidateLimit: 20, mmrLambda: 1,
			});
			const ids = selected.map(({ entry }) => entry.id);
			const expected = entries.get(kind);
			assert.ok(expected);
			assert.equal(ids.includes(expected.current), true);
			assert.equal(ids.includes(expected.legacy), true);
			assert.equal(ids.includes(expected.otherTask), false);
			assert.equal(new Set(ids).size, ids.length);
		}
	} finally {
		database.close();
	}
});

test("ranks cross-task Profiles and applies the existing token budget", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const relevantCrossTask = memory.add({
			...memoryDraft("alpha", "conversation", "架构分析偏好", "项目分析先查看整体架构，再追踪真实调用链。"), kind: "profile",
		}, 1, "测试");
		const compactCrossTask = memory.add({
			...memoryDraft("alpha", "repo-research", "Architecture", "Start broad."), kind: "profile",
		}, 2, "测试");
		const oversizedCrossTask = memory.add({
			...memoryDraft("alpha", "conversation", "Architecture detail", "Architecture ".repeat(160)), kind: "profile",
		}, 3, "测试");

		const ranked = memory.retrieve("daily-intelligence", "alpha", "整体架构真实调用链", {
			memoryScope: "task", memoryKind: "profile", candidateLimit: 20, mmrLambda: 1,
		});
		assert.equal(ranked[0]?.entry.id, relevantCrossTask.id);
		assert.ok(ranked[0]?.reasons.includes("full_text_match"));

		const budgeted = memory.retrieve("daily-intelligence", "alpha", "Architecture", {
			memoryScope: "task", memoryKind: "profile", candidateLimit: 20, maxTokens: 100, mmrLambda: 1,
		});
		assert.equal(budgeted.some(({ entry }) => entry.id === compactCrossTask.id), true);
		assert.equal(budgeted.some(({ entry }) => entry.id === oversizedCrossTask.id), false);
	} finally {
		database.close();
	}
});

test("does not double-count Profiles across task-kind retrieval buckets", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		memory.add({ ...memoryDraft("alpha", "daily-intelligence", "sharedterm current", "sharedterm current preference."), kind: "profile" }, 1, "测试");
		memory.add({ ...memoryDraft("alpha", "conversation", "sharedterm other", "sharedterm other preference."), kind: "profile" }, 2, "测试");
		memory.add({ ...memoryDraft("alpha", "conversation", "sharedterm legacy", "sharedterm legacy preference."), kind: "profile", taskKind: null }, 3, "测试");
		let candidateCount = 0;
		const selected = memory.retrieve("daily-intelligence", "alpha", "sharedterm", {
			memoryScope: "task", memoryKind: "profile", candidateLimit: 20,
			onMetrics: (metrics) => { candidateCount = metrics.candidateCount; },
		});
		assert.equal(candidateCount, 3);
		assert.equal(new Set(selected.map(({ entry }) => entry.id)).size, selected.length);
	} finally {
		database.close();
	}
});

test("scoped candidate retrieval prioritizes project and task buckets in order", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const projectTask = memory.add({ ...memoryDraft("alpha", "repo-research", "项目任务偏好", "架构优先。"), kind: "profile" }, 4, "测试");
		const projectGlobalTask = memory.add({ ...memoryDraft("alpha", "repo-research", "项目通用偏好", "先看调用链。"),
			kind: "profile", taskKind: null }, 3, "测试");
		const globalProjectTask = memory.add({ ...memoryDraft("alpha", "repo-research", "通用任务偏好", "回答保持简洁。"),
			kind: "profile", projectId: null }, 2, "测试");
		const global = memory.add({ ...memoryDraft("alpha", "repo-research", "全局偏好", "先给结论。"),
			kind: "profile", projectId: null, taskKind: null }, 1, "测试");

		const selected = memory.retrieve("repo-research", "alpha", "无关问题", {
			memoryScope: "task", memoryKind: "profile", candidateLimit: 4, limit: 4, mmrLambda: 1,
		});
		assert.deepEqual(selected.map(({ entry }) => entry.id), [projectTask.id, projectGlobalTask.id, globalProjectTask.id, global.id]);
	} finally {
		database.close();
	}
});

test("revalidates cached memory versions before returning a retrieval result", async (context) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-retrieval-cache-"));
	context.after(() => rm(directory, { recursive: true, force: true }));
	const databasePath = join(directory, "memory.sqlite");
	const database = new DatabaseSync(databasePath);
	try {
		const memory = new LongTermMemory(database);
		const entry = memory.add(memoryDraft("alpha", "repo-research", "Redis TTL", "Redis TTL 为 30 秒。"), 1, "测试");
		assert.equal(memory.retrieve("repo-research", "alpha", "Redis TTL")[0].entry.id, entry.id);

		const externalDatabase = new DatabaseSync(databasePath);
		externalDatabase.prepare("UPDATE memories SET version = version + 1, title = ?, content = ?, source_quote = ? WHERE id = ?")
			.run("Kafka Offset", "Kafka 消费偏移由消费者组保存。", "Kafka Offset", entry.id);
		externalDatabase.close();

		const refreshed = memory.retrieve("repo-research", "alpha", "Redis TTL");
		assert.equal(refreshed[0].entry.version, 2);
		assert.equal(refreshed[0].entry.content, "Kafka 消费偏移由消费者组保存。");
	} finally {
		database.close();
	}
});

function memoryDraft(projectId: string, taskKind: TaskKind, title: string, content: string): MemoryDraft {
	return {
		kind: "semantic", projectId, taskKind, title, content, source: "测试源码",
		sourceType: "source", sourceRef: "test.ts", sourceQuote: content, sourceRevision: null,
	};
}
