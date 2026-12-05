// Seeds a temporary SQLite dataset and prints reproducible retrieval benchmark JSON.

import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LongTermMemory, type MemoryKind } from "./long-term-memory.ts";
import type { TaskKind } from "./context-engine.ts";
import { runRetrievalBenchmark, type RetrievalBenchmarkCase } from "./retrieval-benchmark.ts";

type MutableRetrievalBenchmarkCase = Omit<RetrievalBenchmarkCase, "relevantMemoryIds"> & { relevantMemoryIds: string[] };
const DEFAULT_SIZES = [1_000, 10_000, 50_000];
const WARMUP_COUNT = 5;
const DEFAULT_SAMPLE_COUNT = 50;
const TASK_KINDS: readonly (TaskKind | null)[] = [null, "repo-research", "repo-coding", "java-research"];
const MEMORY_KINDS: readonly MemoryKind[] = ["profile", "semantic", "episodic", "procedural"];
const TOPICS = [
	{ id: "redis-ttl", query: "Redis TTL 缓存过期", title: "Redis TTL 缓存过期", content: "Redis 缓存通过 TTL 控制键过期。" },
	{ id: "jwt-rotation", query: "JWT 密钥轮换", title: "JWT 密钥轮换", content: "JWT 验证支持密钥轮换和旧密钥过渡。" },
	{ id: "agent-memory", query: "Agent 长期记忆检索", title: "Agent 长期记忆检索", content: "Agent 长期记忆按任务检索并限制上下文。" },
] as const;

async function main(): Promise<void> {
	const sizes = parseSizes(process.argv[2]);
	const sampleCount = parseSampleCount(process.argv[3]);
	const reports = [];
	for (const size of sizes) reports.push(await runDataset(size, sampleCount));
	process.stdout.write(`${JSON.stringify({ schemaVersion: 2, reports }, null, 2)}\n`);
}

async function runDataset(size: number, sampleCount: number) {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-benchmark-"));
	const databasePath = join(directory, "memory.sqlite");
	const database = new DatabaseSync(databasePath);
	try {
		const memory = new LongTermMemory(database);
		const qualityCases = seed(database, size);
		return runRetrievalBenchmark(memory, {
			taskKind: "repo-research", projectId: "benchmark-project", query: "Redis TTL 缓存策略",
			qualityCases, databaseSize: size, warmupCount: WARMUP_COUNT, sampleCount, storage: "temporary_file",
		});
	} finally {
		database.close();
		await rm(directory, { recursive: true, force: true });
	}
}

function seed(database: DatabaseSync, size: number): RetrievalBenchmarkCase[] {
	const qualityCases: MutableRetrievalBenchmarkCase[] = TOPICS.map((topic) => ({
		id: topic.id,
		taskKind: "repo-research",
		projectId: "benchmark-project",
		query: topic.query,
		relevantMemoryIds: [],
	}));
	const insert = database.prepare(`
		INSERT INTO memories (
			id, version, kind, project_id, task_kind, title, content, source,
			source_type, source_ref, source_quote, source_revision, updated_at
		) VALUES (?, 1, ?, ?, ?, ?, ?, 'benchmark fixture', 'source', ?, '', NULL, ?)
	`);
	database.exec("BEGIN IMMEDIATE");
	try {
		for (let index = 0; index < size; index++) {
			const topicIndex = index % 25 === 0 ? Math.floor(index / 25) % TOPICS.length : -1;
			const topic = topicIndex < 0 ? undefined : TOPICS[topicIndex];
			const kind = MEMORY_KINDS[index % MEMORY_KINDS.length]!;
			const projectId = index % 10 === 0 ? null : index % 10 === 1 ? "other-project" : "benchmark-project";
			const taskKind = TASK_KINDS[index % TASK_KINDS.length]!;
			const id = `benchmark-${index}`;
			const title = topic === undefined ? `普通记忆 ${index}` : `${topic.title} ${index}`;
			const content = topic === undefined ? `用于基准测量的无关记录 ${index}。` : `${topic.content} 样本编号 ${index}。`;
			insert.run(id, kind, projectId, taskKind, title, content, `fixtures/${index}.md`, index);
			if (topicIndex >= 0) qualityCases[topicIndex]!.relevantMemoryIds.push(id);
		}
		database.exec("COMMIT");
	} catch (error) {
		database.exec("ROLLBACK");
		throw error;
	}
	return qualityCases;
}

function parseSizes(value: string | undefined): number[] {
	if (value === undefined) return DEFAULT_SIZES;
	const sizes = value.split(",").map(Number);
	if (sizes.length === 0 || sizes.some((size) => !Number.isSafeInteger(size) || size < 100 || size > 100_000)) {
		throw new Error("sizes must be comma-separated integers from 100 to 100000");
	}
	return sizes;
}

function parseSampleCount(value: string | undefined): number {
	if (value === undefined) return DEFAULT_SAMPLE_COUNT;
	const count = Number(value);
	if (!Number.isSafeInteger(count) || count < 3 || count > 1_000) {
		throw new Error("sample count must be an integer from 3 to 1000");
	}
	return count;
}

await main();
