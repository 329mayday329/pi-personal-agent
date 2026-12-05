// Verifies that raw memory preserves distinct task evidence and deduplicates exact retries.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryCandidateStore } from "../src/memory-candidate-store.ts";
import { MemoryConsolidator } from "../src/memory-consolidator.ts";
import { LongTermMemory } from "../src/long-term-memory.ts";
import { MemoryRawStore } from "../src/memory-raw-store.ts";
import type { MemoryProposal } from "../src/memory-candidate-store.ts";

test("keeps one raw entry per distinct run and ignores duplicate retries", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const raw = new MemoryRawStore(database);
		const proposal: MemoryProposal = {
			draft: { kind: "semantic", title: "缓存 TTL", content: "缓存 TTL 为 60 秒。" },
			evidence: { kind: "source", label: "Cache.java", quote: "ttlSeconds = 60;", sourceRevision: "revision-a" },
		};
		raw.record("run-1", "shortlink-main", "repo-research", [proposal], 100);
		raw.record("run-1", "shortlink-main", "repo-research", [proposal], 200);
		raw.record("run-2", "shortlink-main", "repo-research", [proposal], 300);

		assert.deepEqual(raw.recent(10).map(({ traceId, projectId, taskKind, draft, evidence, createdAt }) =>
			({ traceId, projectId, taskKind, draft, evidence, createdAt })), [
			{ traceId: "run-2", projectId: "shortlink-main", taskKind: "repo-research", draft: proposal.draft,
				evidence: proposal.evidence, createdAt: 300 },
			{ traceId: "run-1", projectId: "shortlink-main", taskKind: "repo-research", draft: proposal.draft,
				evidence: proposal.evidence, createdAt: 100 },
		]);
	} finally {
		database.close();
	}
});

test("reopens pending raw entries and promotes them into the review candidate queue", async (context) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-consolidation-"));
	context.after(() => rm(directory, { recursive: true, force: true }));
	const databasePath = join(directory, "memory.sqlite");
	const proposal: MemoryProposal = {
		draft: { kind: "semantic", title: "缓存 TTL", content: "缓存 TTL 为 60 秒。" },
		evidence: { kind: "source", label: "Cache.java", quote: "ttlSeconds = 60;" },
	};
	const first = new DatabaseSync(databasePath);
	new MemoryRawStore(first).record("run-1", "shortlink-main", "repo-research", [proposal], 100);
	first.close();

	const database = new DatabaseSync(databasePath);
	try {
		const raw = new MemoryRawStore(database);
		const candidates = new MemoryCandidateStore(database, new LongTermMemory(database));
		new MemoryConsolidator(raw, candidates).processDue();
		assert.equal(raw.recent(1)[0]?.status, "consolidated");
		assert.deepEqual(candidates.pending().map(({ traceId, draft, evidence }) => [traceId, draft.title, evidence.quote]), [
			["run-1", "缓存 TTL", "ttlSeconds = 60;"],
		]);
	} finally {
		database.close();
	}
});

test("queues raw entries created before consolidation was enabled", () => {
	const database = new DatabaseSync(":memory:");
	try {
		database.exec(`
			CREATE TABLE memory_raw_entries (
				id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, project_id TEXT NOT NULL, task_kind TEXT NOT NULL,
				kind TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, evidence TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				UNIQUE(trace_id, project_id, task_kind, kind, title, content, evidence)
			);
			INSERT INTO memory_raw_entries
				(id, trace_id, project_id, task_kind, kind, title, content, evidence, created_at)
			VALUES ('raw-1', 'run-1', 'shortlink-main', 'repo-research', 'semantic', '缓存 TTL',
				'缓存 TTL 为 60 秒。', '{"kind":"source","label":"Cache.java","quote":"ttlSeconds = 60;"}', 100);
		`);
		const raw = new MemoryRawStore(database);
		const candidates = new MemoryCandidateStore(database, new LongTermMemory(database));
		assert.equal(raw.recent(1)[0]?.status, "pending");
		new MemoryConsolidator(raw, candidates).processDue();
		assert.equal(raw.recent(1)[0]?.status, "consolidated");
		assert.equal(candidates.pending()[0]?.traceId, "run-1");
	} finally {
		database.close();
	}
});
