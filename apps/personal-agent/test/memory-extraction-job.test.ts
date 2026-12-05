// Verifies durable extraction jobs, idempotent enqueueing, and bounded retry scheduling.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { MemoryExtractionInput } from "../src/memory-extraction-job-store.ts";
import { MemoryCapture } from "../src/memory-capture.ts";
import { MemoryEngine } from "../src/memory-engine.ts";
import { MemoryExtractionJobStore } from "../src/memory-extraction-job-store.ts";
import type { MemoryRolloutSummary } from "../src/memory-rollout-summary.ts";

const summary: MemoryRolloutSummary = {
	taskKind: "repo-research",
	outcome: "completed",
	elapsedMs: 120,
	profileVersions: [1],
	retrieval: { level: "L1", reason: "task_default", scope: "project", disposition: "cache_miss", selectedCount: 1 },
	tools: [{ name: "personal_repo_read", outcome: "completed" }],
	planning: {
		plans: [{ revision: 1, cause: "initial", taskCount: 1 }],
		delegatedTaskCount: 1,
		findings: { verified: 1, blocked: 0, unverified: 0 },
		qualityOutcomes: ["accepted"],
	},
};

const input: MemoryExtractionInput = {
	traceId: "trace-1",
	projectId: "shortlink-main",
	taskKind: "repo-research",
	message: "分析缓存",
	reply: "已确认缓存 TTL。",
	sources: [{ label: "Cache.ts", text: "const ttlSeconds = 60;" }],
	rolloutSummary: summary,
};

test("resumes a persisted extraction job after reopening the memory database", async (context) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-jobs-"));
	context.after(() => rm(directory, { recursive: true, force: true }));
	const databasePath = join(directory, "memory.sqlite");
	const first = new MemoryEngine(databasePath);
	first.extractionJobs.enqueue(input, 100);
	first.close();

	const memory = new MemoryEngine(databasePath);
	try {
		const capture = new MemoryCapture(memory.extractionJobs, memory.rawMemories, memory.candidates, async (message) => {
			const request = JSON.parse(message) as { rolloutSummary: MemoryRolloutSummary | null };
			assert.deepEqual(request.rolloutSummary, summary);
			return JSON.stringify([{
				kind: "semantic", title: "缓存 TTL", content: "缓存 TTL 为 60 秒。",
				sourceIndex: 2, quote: "const ttlSeconds = 60;",
			}]);
		});
		await capture.drain();
		assert.deepEqual(memory.extractionJobs.get(input.traceId), {
			traceId: input.traceId, status: "completed", attempts: 1, availableAt: 100, error: null,
		});
		assert.deepEqual(memory.candidates.pending().map(({ traceId, draft }) => [traceId, draft.title]), [
			[input.traceId, "缓存 TTL"],
		]);
		assert.deepEqual(memory.rawMemories.recent(1).map(({ traceId, draft, evidence }) => [traceId, draft.title, evidence.quote]), [
			[input.traceId, "缓存 TTL", "const ttlSeconds = 60;"],
		]);
		assert.deepEqual(memory.extractionJobs.recentRolloutSummaries(1), [
			{ traceId: input.traceId, summary, createdAt: 100 },
		]);
	} finally {
		memory.close();
	}
});

test("enqueues one extraction per trace id", async () => {
	const memory = new MemoryEngine(":memory:");
	let calls = 0;
	try {
		const capture = new MemoryCapture(memory.extractionJobs, memory.rawMemories, memory.candidates, async () => {
			calls++;
			return JSON.stringify([{
				kind: "episodic", title: "完成缓存分析", content: "完成缓存分析任务。", sourceIndex: 1, quote: "已确认缓存 TTL。",
			}]);
		});
		capture.enqueue(input);
		capture.enqueue({ ...input, reply: "重复提交" });
		await capture.drain();
		assert.equal(calls, 1);
		assert.equal(memory.candidates.pending().length, 1);
		assert.equal(memory.extractionJobs.get(input.traceId)?.status, "completed");
	} finally {
		memory.close();
	}
});

test("retries with backoff and marks the job failed after the attempt limit", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const jobs = new MemoryExtractionJobStore(database);
		jobs.enqueue(input, 100);
		const first = jobs.claim(100, 1_000);
		assert.ok(first);
		jobs.retry(first, "extraction_failed", 100);
		assert.deepEqual(jobs.get(input.traceId), {
			traceId: input.traceId, status: "queued", attempts: 1, availableAt: 2_100, error: "extraction_failed",
		});
		assert.equal(jobs.claim(2_099, 1_000), undefined);

		const second = jobs.claim(2_100, 1_000);
		assert.ok(second);
		assert.equal(second.attempts, 2);
		jobs.retry(second, "extraction_failed", 2_100);
		const third = jobs.claim(6_100, 1_000);
		assert.ok(third);
		assert.equal(third.attempts, 3);
		jobs.retry(third, "extraction_failed", 6_100);
		assert.equal(jobs.get(input.traceId)?.status, "failed");
		assert.equal(jobs.claim(20_000, 1_000), undefined);
	} finally {
		database.close();
	}
});

test("renews an active lease and reclaims it after it expires", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const jobs = new MemoryExtractionJobStore(database);
		jobs.enqueue(input, 100);
		const active = jobs.claim(100, 50);
		assert.ok(active);
		jobs.renew(active, 140, 50);
		assert.equal(jobs.claim(150, 50), undefined);
		const recovered = jobs.claim(190, 50);
		assert.equal(recovered?.traceId, input.traceId);
		assert.equal(recovered?.attempts, 2);
	} finally {
		database.close();
	}
});
