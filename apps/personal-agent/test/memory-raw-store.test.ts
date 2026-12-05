// Verifies that raw memory preserves distinct task evidence and deduplicates exact retries.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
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
