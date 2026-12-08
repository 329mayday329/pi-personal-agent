import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { MemoryCandidateStore } from "../src/memory-candidate-store.ts";
import { MemoryCapture } from "../src/memory-capture.ts";
import { MemoryExtractionJobStore } from "../src/memory-extraction-job-store.ts";
import { LongTermMemory } from "../src/long-term-memory.ts";
import { MemoryRawStore } from "../src/memory-raw-store.ts";

test("captures completed milestones from scenarios 009 and 029 without treating future work as completed", async () => {
	const cases = [
		{
			scenarioId: "scenario-009",
			message: "请完成 TypeScript 批量导入当前阶段的工作并总结结果。",
			reply: "已完成阶段结果：发现重试接口会重新处理已成功的行。下一阶段需要结合剩余目标继续推进。",
			content: "发现重试接口会重新处理已成功的行",
			quote: "发现重试接口会重新处理已成功的行",
		},
		{
			scenarioId: "scenario-029",
			message: "请整理大学英语写作练习本阶段的结果，并告诉我完成了什么。",
			reply: "已完成：发现两篇练习的主要问题是论据和论点脱节。相关记录已交付。",
			content: "大学英语写作练习：发现两篇练习的主要问题是论据和论点脱节",
			quote: "发现两篇练习的主要问题是论据和论点脱节",
		},
	];
	for (const scenario of cases) {
		const database = new DatabaseSync(":memory:");
		try {
			const memory = new LongTermMemory(database);
			const candidates = new MemoryCandidateStore(database, memory);
			const capture = new MemoryCapture(
				new MemoryExtractionJobStore(database), new MemoryRawStore(database), candidates,
				async (_message, systemContext) => {
					assert.match(systemContext, /已完成阶段结果/);
					assert.match(systemContext, /不要把未来计划或未完成待办写成已完成事实/);
					return JSON.stringify([{
						kind: "episodic", title: scenario.scenarioId, content: scenario.content,
						sourceIndex: 1, quote: scenario.quote,
					}]);
				},
			);
			capture.enqueue({
				traceId: scenario.scenarioId, projectId: scenario.scenarioId, taskKind: "conversation",
				message: scenario.message, reply: scenario.reply, sources: [],
			});
			await capture.drain();
			const [candidate] = candidates.pending();
			assert.equal(candidate?.draft.kind, "episodic");
			assert.equal(candidate?.draft.content, scenario.content);
			assert.equal(candidate?.evidence.quote, scenario.quote);
		} finally {
			database.close();
		}
	}
});

test("does not link a Profile replacement unless its old preference phrase is in the same Quote", async () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const candidates = new MemoryCandidateStore(database, memory);
		const capture = new MemoryCapture(
			new MemoryExtractionJobStore(database), new MemoryRawStore(database), candidates,
			async () => JSON.stringify([{
				kind: "profile", title: "新偏好", content: "新的分栏偏好", sourceIndex: 0,
				quote: "以后采用分栏格式。", supersedesQuote: "旧的混写偏好",
			}]),
		);
		capture.enqueue({
			traceId: "unsupported-replacement-quote", projectId: "persona-a", taskKind: "conversation",
			message: "以后采用分栏格式。", reply: "收到。", sources: [],
		});
		await capture.drain();
		assert.deepEqual(candidates.pending(), []);
	} finally {
		database.close();
	}
});
