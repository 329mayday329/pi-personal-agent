import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { MemoryCandidateStore } from "../src/memory-candidate-store.ts";
import { MemoryCapture } from "../src/memory-capture.ts";
import { MemoryExtractionJobStore } from "../src/memory-extraction-job-store.ts";
import { LongTermMemory } from "../src/long-term-memory.ts";
import { MemoryRawStore } from "../src/memory-raw-store.ts";

test("retains cited source evidence and clean repository revision after candidate approval", async () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const candidates = new MemoryCandidateStore(database, memory);
		const jobs = new MemoryExtractionJobStore(database);
		const raw = new MemoryRawStore(database);
		const revision = "a".repeat(40);
		const capture = new MemoryCapture(jobs, raw, candidates, async () => JSON.stringify([{
			kind: "semantic", title: "缓存 TTL", content: "缓存 TTL 为 60 秒。",
			sourceIndex: 2, quote: "ttlSeconds = 60;",
		}]));
		capture.enqueue({
			traceId: "run-42", projectId: "shortlink-main", taskKind: "java-research", message: "分析缓存",
			reply: "缓存 TTL 为 60 秒。", sourceRevision: revision,
			sources: [{ label: "Cache.java", text: "int ttlSeconds = 60;" }],
		});
		await capture.drain();
		const [candidate] = candidates.pending();
		assert.deepEqual(candidate.evidence, {
			kind: "source", label: "Cache.java", quote: "ttlSeconds = 60;", sourceRevision: revision,
		});
		const approved = candidates.decide(candidate.id, "approve", 50);
		assert.equal(approved?.status, "approved");
		const [entry] = memory.recent();
		assert.equal(entry.sourceType, "source");
		assert.equal(entry.sourceRef, "run-42:Cache.java");
		assert.equal(entry.sourceQuote, "ttlSeconds = 60;");
		assert.equal(entry.sourceRevision, revision);
		assert.deepEqual(memory.revisions(entry.id)?.map(({ sourceQuote, sourceRevision }) => [sourceQuote, sourceRevision]), [
			["ttlSeconds = 60;", revision],
		]);
	} finally {
		database.close();
	}
});
