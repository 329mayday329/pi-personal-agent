import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { MemoryCandidateStore } from "../src/memory-candidate-store.ts";
import { LongTermMemory } from "../src/long-term-memory.ts";

test("deduplicates exact proposals and surfaces same-scope content conflicts", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const candidates = new MemoryCandidateStore(database, memory);
		const evidence = { kind: "source" as const, label: "Cache.java", quote: "TTL 配置" };
		const propose = (content: string) => candidates.propose("run-" + content, "project-a", "java-research", [{
			draft: { kind: "semantic", title: "缓存 TTL", content },
			evidence,
		}]);

		propose("TTL 为 60 秒");
		propose("TTL 为 90 秒");
		propose("TTL 为 60 秒");
		const pending = candidates.pending();
		assert.equal(pending.length, 2);
		for (const candidate of pending) {
			assert.deepEqual(candidate.conflicts.map(({ kind, content }) => [kind, content]), [
				["pending_candidate", candidate.draft.content === "TTL 为 60 秒" ? "TTL 为 90 秒" : "TTL 为 60 秒"],
			]);
		}

		const approvedCandidate = pending.find(({ draft }) => draft.content === "TTL 为 60 秒");
		assert.ok(approvedCandidate);
		const approved = candidates.decide(approvedCandidate.id, "approve", 100);
		assert.equal(approved?.status, "approved");
		const remaining = candidates.pending();
		assert.equal(remaining.length, 1);
		assert.deepEqual(remaining[0].conflicts.map(({ kind, id, content }) => [kind, id, content]), [
			["approved_memory", approved?.memoryId, "TTL 为 60 秒"],
		]);

		memory.add({
			kind: "semantic",
			projectId: "project-a",
			taskKind: "java-research",
			title: "已批准事实",
			content: "该内容已存在",
			source: "单元测试",
			sourceType: "source",
			sourceRef: "memory-governance.test.ts",
			sourceQuote: "该内容已存在",
			sourceRevision: null,
		}, 101, "单元测试");
		candidates.propose("run-approved-duplicate", "project-a", "java-research", [{
			draft: { kind: "semantic", title: "已批准事实", content: "该内容已存在" },
			evidence,
		}]);
		assert.equal(candidates.pending().length, 1);
	} finally {
		database.close();
	}
});

test("does not report candidates from another task scope as conflicts", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const candidates = new MemoryCandidateStore(database, memory);
		const evidence = { kind: "source" as const, label: "Cache.java", quote: "TTL 配置" };
		for (const [taskKind, content] of [
			["java-research", "TTL 为 60 秒"],
			["repo-coding", "TTL 为 90 秒"],
		] as const) {
			candidates.propose("run-" + taskKind, "project-a", taskKind, [{
				draft: { kind: "semantic", title: "缓存 TTL", content },
				evidence,
			}]);
		}
		assert.deepEqual(candidates.pending().map(({ conflicts }) => conflicts), [[], []]);
	} finally {
		database.close();
	}
});
