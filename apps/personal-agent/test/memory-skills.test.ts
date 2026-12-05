// Verifies that procedural memory needs repeated independent runs before owner review.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { MemoryCandidateStore } from "../src/memory-candidate-store.ts";
import { MemoryCapture } from "../src/memory-capture.ts";
import { MemoryExtractionJobStore } from "../src/memory-extraction-job-store.ts";
import { LongTermMemory } from "../src/long-term-memory.ts";
import { MemoryRawStore } from "../src/memory-raw-store.ts";

test("surfaces a skill candidate only after three matching completed runs and retains their evidence", async () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const candidates = new MemoryCandidateStore(database, memory);
		const jobs = new MemoryExtractionJobStore(database);
		candidates.propose("invalid-run", "project-a", "repo-research", [{
			draft: { kind: "procedural", title: "缓存分析流程", content: "先检查入口，再追踪缓存调用链。" },
			evidence: {
				kind: "answer",
				label: "本轮回答",
				quote: "本轮先检查入口，再沿调用链确认缓存读写和失效策略，分析后完成任务。",
				supportingRuns: ["run-1", "run-1", "run-1"].map((traceId) => ({
					traceId, label: "本轮回答", quote: "本轮先检查入口，再沿调用链确认缓存读写和失效策略，分析后完成任务。",
				})),
			},
		}]);
		assert.deepEqual(candidates.pending(), []);
		const capture = new MemoryCapture(jobs, new MemoryRawStore(database), candidates, async (_message, prompt) => {
			assert.match(prompt, /至少 3 次独立完成任务/);
			return JSON.stringify([{
				kind: "procedural",
				title: "缓存分析流程",
				content: "先检查入口，再沿调用链确认缓存读写和失效策略。",
				sourceIndex: 1,
				quote: "本轮先检查入口，再沿调用链确认缓存读写和失效策略，分析后完成任务。",
			}]);
		});
		const run = async (traceId: string, projectId: string, taskKind: "repo-research" | "repo-coding") => {
			capture.enqueue({
				traceId,
				projectId,
				taskKind,
				message: "分析缓存",
				reply: "本轮先检查入口，再沿调用链确认缓存读写和失效策略，分析后完成任务。",
				sources: [],
			});
			await capture.drain();
		};

		await run("run-1", "project-a", "repo-research");
		await run("run-1", "project-a", "repo-research");
		await run("run-2", "project-a", "repo-research");
		await run("run-other-project", "project-b", "repo-research");
		await run("run-other-task", "project-a", "repo-coding");
		assert.deepEqual(candidates.pending(), []);

		await run("run-3", "project-a", "repo-research");
		const candidate = candidates.pending()[0];
		assert.ok(candidate);
		assert.equal(candidate.draft.kind, "procedural");
		assert.deepEqual(candidate.evidence.supportingRuns?.map(({ traceId }) => traceId).sort(), ["run-1", "run-2", "run-3"]);

		const approved = candidates.decide(candidate.id, "approve", Date.now());
		assert.equal(approved?.status, "approved");
		assert.equal(approved?.draft.sourceType, "trajectory");
		assert.match(approved?.draft.sourceQuote ?? "", /run-1/);
		assert.match(approved?.draft.sourceQuote ?? "", /run-2/);
		assert.match(approved?.draft.sourceQuote ?? "", /run-3/);
		assert.equal(memory.recent()[0]?.kind, "procedural");
	} finally {
		database.close();
	}
});
