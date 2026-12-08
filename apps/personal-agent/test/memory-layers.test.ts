import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { MemoryCandidateStore } from "../src/memory-candidate-store.ts";
import { MemoryCapture } from "../src/memory-capture.ts";
import { MemoryExtractionJobStore } from "../src/memory-extraction-job-store.ts";
import { LongTermMemory } from "../src/long-term-memory.ts";
import { MemoryRawStore } from "../src/memory-raw-store.ts";

test("migrates memory and revision kinds into four layers and normalizes pending candidates", () => {
	const database = new DatabaseSync(":memory:");
	try {
		database.exec(`
			CREATE TABLE memories (
				id TEXT PRIMARY KEY, version INTEGER NOT NULL, kind TEXT NOT NULL, project_id TEXT,
				task_kind TEXT, title TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL, updated_at INTEGER NOT NULL
			);
			CREATE TABLE memory_revisions (
				memory_id TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL, project_id TEXT,
				task_kind TEXT, title TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL,
				reason TEXT NOT NULL, changed_at INTEGER NOT NULL, PRIMARY KEY(memory_id, version)
			);
			CREATE TABLE memory_candidates (
				id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, project_id TEXT NOT NULL,
				kind TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, evidence TEXT NOT NULL,
				status TEXT NOT NULL DEFAULT 'pending', memory_id TEXT,
				UNIQUE(project_id, kind, title, content)
			);
		`);
		const memories = [
			["profile", "preference", null],
			["semantic", "project_fact", "project-a"],
			["episodic-progress", "task_progress", "project-a"],
			["episodic-result", "delivered_result", "project-a"],
		] as const;
		const insertMemory = database.prepare(`
			INSERT INTO memories (id, version, kind, project_id, task_kind, title, content, source, updated_at)
			VALUES (?, 2, ?, ?, 'repo-research', ?, '内容', '', 20)
		`);
		const insertRevision = database.prepare(`
			INSERT INTO memory_revisions (memory_id, version, kind, project_id, task_kind, title, content, source, reason, changed_at)
			VALUES (?, 1, ?, ?, 'repo-research', ?, '旧内容', '', '旧原因', 10)
		`);
		for (const [id, kind, projectId] of memories) {
			insertMemory.run(id, kind, projectId, id);
			insertRevision.run(id, kind, projectId, id);
		}
		database.prepare(`
			INSERT INTO memory_candidates (id, trace_id, project_id, kind, title, content, evidence)
			VALUES ('candidate', 'trace', 'project-a', 'project_fact', '缓存事实', '缓存 TTL 为 60 秒',
				'{"kind":"source","label":"Cache.java","quote":"TTL 为 60 秒"}')
		`).run();

		const memory = new LongTermMemory(database);
		const candidates = new MemoryCandidateStore(database, memory);
		assert.deepEqual(memory.recent().map(({ id, kind }) => [id, kind]), [
			["episodic-result", "episodic"],
			["episodic-progress", "episodic"],
			["semantic", "semantic"],
			["profile", "profile"],
		]);
		for (const [id, legacyKind, expectedKind] of [
			["profile", "preference", "profile"],
			["semantic", "project_fact", "semantic"],
			["episodic-progress", "task_progress", "episodic"],
			["episodic-result", "delivered_result", "episodic"],
		] as const) {
			const revisions = memory.revisions(id);
			assert.deepEqual(revisions?.map(({ kind }) => kind), [expectedKind, expectedKind]);
			assert.notEqual(revisions?.[0].kind, legacyKind);
		}
		assert.equal(candidates.pending()[0].draft.kind, "semantic");
		assert.equal(candidates.pending()[0].draft.taskKind, "java-research");
		candidates.propose("trace-2", "project-a", "repo-research", [{
			draft: { kind: "semantic", title: "缓存事实", content: "缓存 TTL 为 60 秒" },
			evidence: { kind: "source", label: "Cache.ts", quote: "TTL 为 60 秒" },
		}]);
		assert.deepEqual(candidates.pending().map(({ draft }) => draft.taskKind).sort(), ["java-research", "repo-research"]);
		assert.equal(memory.add({
			kind: "procedural", projectId: null, taskKind: "repo-research",
			title: "已验证的分析流程", content: "先看入口，再追踪调用链。", source: "验证运行 run-42",
		sourceType: "trajectory", sourceRef: "run-42", sourceQuote: "先看入口，再追踪调用链。", sourceRevision: null,
		}, 30, "人工验证").kind, "procedural");

		new LongTermMemory(database);
		assert.equal(memory.recent().length, 5);
		assert.equal(memory.revisions("semantic")?.length, 2);
	} finally {
		database.close();
	}
});

test("does not promote a single-run method into procedural memory", async () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const candidates = new MemoryCandidateStore(database, memory);
		const jobs = new MemoryExtractionJobStore(database);
		const raw = new MemoryRawStore(database);
		const capture = new MemoryCapture(jobs, raw, candidates, async (_message, systemContext) => {
			assert.match(systemContext, /多次成功并经独立任务验证/);
			assert.match(systemContext, /已完成阶段结果/);
			assert.match(systemContext, /每个关键事实都必须由该条 quote 单独完整支持/);
			assert.match(systemContext, /supersedesQuote/);
			return JSON.stringify([{
				kind: "procedural", title: "缓存分析流程", content: "先看入口，再看缓存实现。",
				sourceIndex: 1, quote: "本轮先检查入口，再沿调用链确认缓存读写和失效策略，分析后完成任务。",
			}]);
		});
		capture.enqueue({ traceId: "run-1", projectId: "project-a", taskKind: "java-research",
			message: "分析缓存", reply: "本轮先检查入口，再沿调用链确认缓存读写和失效策略，分析后完成任务。", sources: [] });
		await capture.drain();
		assert.deepEqual(candidates.pending(), []);
	} finally {
		database.close();
	}
});
