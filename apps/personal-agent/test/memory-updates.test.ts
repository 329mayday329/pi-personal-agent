import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { MemoryCandidateStore } from "../src/memory-candidate-store.ts";
import { MemoryCapture } from "../src/memory-capture.ts";
import { MemoryExtractionJobStore } from "../src/memory-extraction-job-store.ts";
import { LongTermMemory } from "../src/long-term-memory.ts";
import { MemoryRawStore } from "../src/memory-raw-store.ts";

test("keeps the old Profile active until approval, then updates it with a traceable revision", async () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const candidates = new MemoryCandidateStore(database, memory);
		const old = memory.add({
			kind: "profile", projectId: "persona-034", taskKind: "conversation", title: "旧排版偏好",
			content: "企业差旅审批梳理：政策与建议混在一起写", source: "历史用户表达", sourceType: "user",
			sourceRef: "history-old", sourceQuote: "之前偏好政策与建议混在一起写。", sourceRevision: null,
		}, 1, "用户确认");
		const capture = new MemoryCapture(
			new MemoryExtractionJobStore(database), new MemoryRawStore(database), candidates,
			async () => JSON.stringify([{
				kind: "profile", title: "新排版偏好", content: "企业差旅审批梳理：报告把制度条文和操作建议分栏",
				sourceIndex: 0,
				quote: "以后关于企业差旅审批梳理，请改为报告把制度条文和操作建议分栏，不再沿用旧的政策与建议混在一起写。",
				supersedesQuote: "政策与建议混在一起写",
			}]),
		);
		capture.enqueue({
			traceId: "preference-update", projectId: "persona-034", taskKind: "conversation",
			message: "以后关于企业差旅审批梳理，请改为报告把制度条文和操作建议分栏，不再沿用旧的政策与建议混在一起写。",
			reply: "更新生效前先交由用户审核。", sources: [],
		});
		await capture.drain();

		const [candidate] = candidates.pending();
		assert.equal(candidate.evidence.supersedesQuote, "政策与建议混在一起写");
		assert.deepEqual(candidate.replacement, {
			kind: "matched", memoryId: old.id, version: 1, content: old.content,
		});
		assert.ok(candidate.conflicts.some(({ kind, id }) => kind === "replacement_target" && id === old.id));
		assert.equal(memory.readVersion(old.id, 1, 2)?.content, old.content);
		assert.equal(memory.recent().length, 1);

		const approved = candidates.decide(candidate.id, "approve", 3);
		assert.equal(approved?.memoryId, old.id);
		assert.equal(memory.readVersion(old.id, 1, 4), undefined);
		assert.equal(memory.readVersion(old.id, 2, 4)?.content, "企业差旅审批梳理：报告把制度条文和操作建议分栏");
		assert.deepEqual(memory.revisions(old.id)?.map(({ version, content }) => [version, content]), [
			[1, old.content],
			[2, "企业差旅审批梳理：报告把制度条文和操作建议分栏"],
		]);
		const selected = memory.retrieve("conversation", "persona-034", "企业差旅审批梳理 政策 建议 分栏", {
			memoryScope: "task", memoryKind: "profile", candidateLimit: 20, mmrLambda: 1,
		});
		assert.deepEqual(selected.map(({ entry }) => entry.content), ["企业差旅审批梳理：报告把制度条文和操作建议分栏"]);
	} finally {
		database.close();
	}
});

test("does not approve an update when its old Profile target is missing or ambiguous", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const candidates = new MemoryCandidateStore(database, memory);
		const proposal = (traceId: string, content: string, quote: string) => candidates.propose(traceId, "persona-a", "conversation", [{
			draft: { kind: "profile", title: "新偏好", content },
			evidence: { kind: "user", label: "用户消息", quote, supersedesQuote: "旧偏好" },
		}]);

		proposal("missing-target", "新的偏好版本一", "改为新偏好，不再使用旧偏好");
		const [missing] = candidates.pending();
		assert.deepEqual(missing.replacement, { kind: "missing", quote: "旧偏好" });
		assert.throws(() => candidates.decide(missing.id, "approve", 10), /memory_replacement_target_missing/);
		assert.equal(memory.recent().length, 0);

		memory.add({
			kind: "profile", projectId: "persona-a", taskKind: "conversation", title: "旧偏好 1", content: "旧偏好一",
			source: "test", sourceType: "user", sourceRef: null, sourceQuote: "旧偏好一", sourceRevision: null,
		}, 11, "test");
		memory.add({
			kind: "profile", projectId: "persona-a", taskKind: "repo-research", title: "旧偏好 2", content: "旧偏好二",
			source: "test", sourceType: "user", sourceRef: null, sourceQuote: "旧偏好二", sourceRevision: null,
		}, 12, "test");
		proposal("ambiguous-target", "新的偏好版本二", "改为新偏好，不再使用旧偏好");
		const ambiguous = candidates.pending().find(({ traceId }) => traceId === "ambiguous-target");
		assert.ok(ambiguous);
		assert.equal(ambiguous?.replacement?.kind, "ambiguous");
		assert.throws(() => candidates.decide(ambiguous.id, "approve", 13), /memory_replacement_target_ambiguous/);
		assert.equal(memory.recent().length, 2);
	} finally {
		database.close();
	}
});
