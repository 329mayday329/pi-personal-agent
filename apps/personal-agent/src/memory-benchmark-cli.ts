// Seeds a temporary SQLite dataset and prints reproducible retrieval benchmark JSON.

import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LongTermMemory, type MemoryKind } from "./long-term-memory.ts";
import type { TaskKind } from "./context-engine.ts";
import { runRetrievalBenchmark } from "./retrieval-benchmark.ts";

const DEFAULT_SIZES = [1_000, 10_000, 50_000];
const WARMUP_COUNT = 5;
const DEFAULT_SAMPLE_COUNT = 50;
const TASK_KINDS: readonly (TaskKind | null)[] = [null, "repo-research", "repo-coding", "java-research"];
const MEMORY_KINDS: readonly MemoryKind[] = ["profile", "semantic", "episodic", "procedural"];

async function main(): Promise<void> {
	const sizes = parseSizes(process.argv[2]);
	const sampleCount = parseSampleCount(process.argv[3]);
	const reports = [];
	for (const size of sizes) reports.push(await runDataset(size, sampleCount));
	process.stdout.write(`${JSON.stringify({ schemaVersion: 1, reports }, null, 2)}\n`);
}

async function runDataset(size: number, sampleCount: number) {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-benchmark-"));
	const databasePath = join(directory, "memory.sqlite");
	const database = new DatabaseSync(databasePath);
	try {
		const memory = new LongTermMemory(database);
		seed(database, size);
		return runRetrievalBenchmark(memory, {
			taskKind: "repo-research", projectId: "benchmark-project", query: "Redis TTL 缓存策略",
			databaseSize: size, warmupCount: WARMUP_COUNT, sampleCount, storage: "temporary_file",
		});
	} finally {
		database.close();
		await rm(directory, { recursive: true, force: true });
	}
}

function seed(database: DatabaseSync, size: number): void {
	const insert = database.prepare(`
		INSERT INTO memories (
			id, version, kind, project_id, task_kind, title, content, source,
			source_type, source_ref, source_quote, source_revision, updated_at
		) VALUES (?, 1, ?, ?, ?, ?, ?, 'benchmark fixture', 'source', ?, '', NULL, ?)
	`);
	database.exec("BEGIN IMMEDIATE");
	try {
		for (let index = 0; index < size; index++) {
			const relevant = index % 25 === 0;
			const kind = MEMORY_KINDS[index % MEMORY_KINDS.length]!;
			const projectId = index % 10 === 0 ? null : index % 10 === 1 ? "other-project" : "benchmark-project";
			const taskKind = TASK_KINDS[index % TASK_KINDS.length]!;
			const title = relevant ? `Redis TTL 缓存策略 ${index}` : `普通记忆 ${index}`;
			const content = relevant ? `Redis 缓存使用 TTL 控制过期时间，样本编号 ${index}。` : `用于基准测量的无关记录 ${index}。`;
			insert.run(`benchmark-${index}`, kind, projectId, taskKind, title, content, `fixtures/${index}.md`, index);
		}
		database.exec("COMMIT");
	} catch (error) {
		database.exec("ROLLBACK");
		throw error;
	}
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
