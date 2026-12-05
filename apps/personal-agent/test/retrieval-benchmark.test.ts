// Verifies retrieval benchmark samples and cache hit reporting.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { LongTermMemory } from "../src/long-term-memory.ts";
import { runRetrievalBenchmark } from "../src/retrieval-benchmark.ts";

test("reports cache misses and hits for L1 through L3 retrieval", () => {
	const database = new DatabaseSync(":memory:");
	try {
		const memory = new LongTermMemory(database);
		const relevantMemoryIds: string[] = [];
		for (let index = 0; index < 48; index++) {
			const kind = index % 4 === 0 ? "profile" : index % 4 === 1 ? "semantic" : index % 4 === 2 ? "episodic" : "procedural";
			const entry = memory.add({
				kind,
				projectId: index % 9 === 0 ? null : "alpha",
				taskKind: index % 7 === 0 ? null : "repo-research",
				title: index % 3 === 0 ? `Redis TTL 缓存 ${index}` : `普通记忆 ${index}`,
				content: index % 3 === 0 ? `Redis 缓存 TTL 记忆样本 ${index}` : `与缓存无关的样本 ${index}`,
				source: "benchmark fixture", sourceType: "source", sourceRef: null,
				sourceQuote: "", sourceRevision: null,
			}, index, "benchmark fixture");
			if (index % 3 === 0) relevantMemoryIds.push(entry.id);
		}

		const report = runRetrievalBenchmark(memory, {
			taskKind: "repo-research", projectId: "alpha", query: "Redis TTL 缓存",
			qualityCases: [{
				id: "redis-cache",
				taskKind: "repo-research",
				projectId: "alpha",
				query: "Redis TTL 缓存",
				relevantMemoryIds,
			}],
			databaseSize: 48, warmupCount: 2, sampleCount: 4, storage: "in_memory",
		}, new Date("2026-12-05T00:00:00.000Z"));

		assert.equal(report.schemaVersion, 2);
		assert.equal(report.createdAt, "2026-12-05T00:00:00.000Z");
		assert.equal(report.databaseSize, 48);
		assert.equal(report.storage, "in_memory");
		assert.equal(report.concurrency, 1);
		assert.equal(report.semanticRetrieval, false);
		assert.equal(report.reranker, "off");
		assert.equal(report.qualityEvaluation, "synthetic_labeled_memory_relevance");
		assert.deepEqual(report.scenarios.map(({ level, cache }) => `${level}:${cache}`), [
			"L1:miss", "L1:hit", "L2:miss", "L2:hit", "L3:miss", "L3:hit",
		]);
		for (const scenario of report.scenarios) {
			assert.equal(scenario.quality.labeledCases, 1);
			assert.equal(scenario.quality.k, 6);
			assert.ok(scenario.quality.precisionAtK >= 0 && scenario.quality.precisionAtK <= 1);
			assert.ok(scenario.quality.recallAtK >= 0 && scenario.quality.recallAtK <= 1);
			assert.ok(scenario.quality.meanReciprocalRankAtK >= 0 && scenario.quality.meanReciprocalRankAtK <= 1);
			assert.equal(scenario.samples, 4);
			assert.ok(scenario.p50Ms >= 0);
			assert.ok(scenario.p95Ms >= scenario.p50Ms);
			assert.equal(scenario.meetsP95Target, scenario.p95Ms <= scenario.targetP95Ms);
			assert.ok(scenario.meanCandidateQueryMs >= 0);
			assert.ok(scenario.meanFullTextQueryMs >= 0);
			assert.ok(scenario.meanRankingMs >= 0);
			assert.ok(scenario.meanCandidateCount > 0);
		}
		for (const scenario of report.scenarios.filter(({ cache }) => cache === "miss")) {
			assert.equal(scenario.cacheHitRate, 0);
		}
		for (const scenario of report.scenarios.filter(({ cache }) => cache === "hit")) {
			assert.equal(scenario.cacheHitRate, 1);
		}
		const l3Miss = report.scenarios.find(({ level, cache }) => level === "L3" && cache === "miss");
		assert.ok(l3Miss);
		assert.ok(l3Miss.quality.recallAtK > 0);
		assert.ok(l3Miss.quality.meanReciprocalRankAtK > 0);
	} finally {
		database.close();
	}
});
