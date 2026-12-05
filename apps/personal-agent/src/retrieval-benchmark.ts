// Measures cold and cached FTS retrieval with reproducible environment metadata.

import { arch, cpus, platform, release } from "node:os";
import type { TaskKind } from "./context-engine.ts";
import type { LongTermMemory, MemoryKind, MemoryRetrievalMetrics, MemoryRetrievalOptions } from "./long-term-memory.ts";
import type { RetrievalLevel } from "./retrieval-router.ts";

export type RetrievalBenchmarkInput = {
	taskKind: TaskKind;
	projectId: string;
	query: string;
	qualityCases: readonly RetrievalBenchmarkCase[];
	databaseSize: number;
	warmupCount: number;
	sampleCount: number;
	storage: "temporary_file" | "in_memory";
};
export type RetrievalBenchmarkCase = {
	id: string;
	taskKind: TaskKind;
	projectId: string;
	query: string;
	relevantMemoryIds: readonly string[];
};
export type RetrievalBenchmarkSample = {
	elapsedMs: number;
	cacheHit: boolean;
	candidateQueryMs: number;
	fullTextQueryMs: number;
	rankingMs: number;
	candidateCount: number;
	fullTextCandidateCount: number;
	selectedCount: number;
	selectedTokenEstimate: number;
};
export type RetrievalBenchmarkScenario = {
	level: RetrievalLevel;
	cache: "miss" | "hit";
	samples: number;
	memoryScope: "task" | "project" | "all";
	candidateLimit: number;
	selectedLimit: number;
	mmrLambda: number;
	memoryKind?: MemoryKind;
	targetP95Ms: number;
	p50Ms: number;
	p95Ms: number;
	meetsP95Target: boolean;
	cacheHitRate: number;
	meanCandidateQueryMs: number;
	meanFullTextQueryMs: number;
	meanRankingMs: number;
	meanCandidateCount: number;
	meanFullTextCandidateCount: number;
	meanSelectedCount: number;
	meanSelectedTokenEstimate: number;
	quality: RetrievalBenchmarkQuality;
};
export type RetrievalBenchmarkQuality = {
	labeledCases: number;
	k: number;
	precisionAtK: number;
	recallAtK: number;
	meanReciprocalRankAtK: number;
};
export type RetrievalBenchmarkReport = {
	schemaVersion: 2;
	createdAt: string;
	environment: { node: string; platform: string; release: string; architecture: string; cpuModel: string; logicalCpuCount: number };
	databaseSize: number;
	storage: RetrievalBenchmarkInput["storage"];
	concurrency: 1;
	warmupCount: number;
	sampleCount: number;
	semanticRetrieval: false;
	reranker: "off";
	qualityEvaluation: "synthetic_labeled_memory_relevance";
	scenarios: RetrievalBenchmarkScenario[];
};

/** Measures L1-L3 retrieval latency and cache behavior without calling a model. */
export function runRetrievalBenchmark(
	memory: LongTermMemory,
	input: RetrievalBenchmarkInput,
	now = new Date(),
): RetrievalBenchmarkReport {
	const scenarios: RetrievalBenchmarkScenario[] = [];
	for (const level of ["L1", "L2", "L3"] as const) {
		const options = optionsFor(level);
		const quality = qualityFor(memory, input.qualityCases, level, options);
		for (let index = 0; index < input.warmupCount; index++) {
			memory.retrieve(input.taskKind, input.projectId, input.query, {
				...options, profileVersion: `benchmark:${level}:warmup:${index}`,
			});
		}
		const cacheMissSamples = sample(memory, input, level, options);
		const warmProfileVersion = `benchmark:${level}:cache-hit`;
		memory.retrieve(input.taskKind, input.projectId, input.query, { ...options, profileVersion: warmProfileVersion });
		const warmSamples = Array.from({ length: input.sampleCount }, () => {
			let measured: MemoryRetrievalMetrics | undefined;
			memory.retrieve(input.taskKind, input.projectId, input.query, {
				...options,
				profileVersion: warmProfileVersion,
				onMetrics: (metrics) => { measured = metrics; },
			});
			if (measured === undefined) throw new Error("retrieval_benchmark_metrics_missing");
			return measured;
		});
		scenarios.push(summarize(level, "miss", options, cacheMissSamples, quality));
		scenarios.push(summarize(level, "hit", options, warmSamples, quality));
	}
	const processors = cpus();
	const cpu = processors[0];
	return {
		schemaVersion: 2,
		createdAt: now.toISOString(),
		environment: {
			node: process.version,
			platform: platform(),
			release: release(),
			architecture: arch(),
			cpuModel: cpu?.model ?? "unknown",
			logicalCpuCount: processors.length,
		},
		databaseSize: input.databaseSize,
		storage: input.storage,
		concurrency: 1,
		warmupCount: input.warmupCount,
		sampleCount: input.sampleCount,
		semanticRetrieval: false,
		reranker: "off",
		qualityEvaluation: "synthetic_labeled_memory_relevance",
		scenarios,
	};
}

function sample(
	memory: LongTermMemory,
	input: RetrievalBenchmarkInput,
	level: RetrievalLevel,
	options: MemoryRetrievalOptions,
): RetrievalBenchmarkSample[] {
	const samples: RetrievalBenchmarkSample[] = [];
	for (let index = 0; index < input.sampleCount; index++) {
		let measured: MemoryRetrievalMetrics | undefined;
		memory.retrieve(input.taskKind, input.projectId, input.query, {
			...options,
			profileVersion: `benchmark:${level}:cache-miss:${index}`,
			onMetrics: (metrics) => { measured = metrics; },
		});
		if (measured === undefined) throw new Error("retrieval_benchmark_metrics_missing");
		samples.push(measured);
	}
	return samples;
}

function optionsFor(level: RetrievalLevel): MemoryRetrievalOptions {
	return {
		candidateLimit: level === "L1" ? 20 : 60,
		limit: 6,
		mmrLambda: level === "L1" ? 1 : 0.7,
		memoryScope: level === "L3" ? "all" : "task",
		...(level === "L1" ? { memoryKind: "profile" as const } : {}),
	};
}

function summarize(
	level: RetrievalLevel,
	cache: "miss" | "hit",
	options: MemoryRetrievalOptions,
	samples: RetrievalBenchmarkSample[],
	quality: RetrievalBenchmarkQuality,
): RetrievalBenchmarkScenario {
	const elapsed = samples.map(({ elapsedMs }) => elapsedMs).toSorted((left, right) => left - right);
	const mean = (select: (sample: RetrievalBenchmarkSample) => number) =>
		samples.reduce((total, current) => total + select(current), 0) / samples.length;
	const p95Ms = rounded(percentile(elapsed, 0.95));
	const targetP95Ms = level === "L1" ? 50 : level === "L2" ? 200 : 800;
	return {
		level,
		cache,
		samples: samples.length,
		memoryScope: options.memoryScope ?? "task",
		candidateLimit: options.candidateLimit ?? 60,
		selectedLimit: options.limit ?? 6,
		mmrLambda: options.mmrLambda ?? 0.5,
		...(options.memoryKind === undefined ? {} : { memoryKind: options.memoryKind }),
		targetP95Ms,
		p50Ms: rounded(percentile(elapsed, 0.5)),
		p95Ms,
		meetsP95Target: p95Ms <= targetP95Ms,
		cacheHitRate: mean(({ cacheHit }) => Number(cacheHit)),
		meanCandidateQueryMs: rounded(mean(({ candidateQueryMs }) => candidateQueryMs)),
		meanFullTextQueryMs: rounded(mean(({ fullTextQueryMs }) => fullTextQueryMs)),
		meanRankingMs: rounded(mean(({ rankingMs }) => rankingMs)),
		meanCandidateCount: mean(({ candidateCount }) => candidateCount),
		meanFullTextCandidateCount: mean(({ fullTextCandidateCount }) => fullTextCandidateCount),
		meanSelectedCount: mean(({ selectedCount }) => selectedCount),
		meanSelectedTokenEstimate: mean(({ selectedTokenEstimate }) => selectedTokenEstimate),
		quality,
	};
}

function qualityFor(
	memory: LongTermMemory,
	cases: readonly RetrievalBenchmarkCase[],
	level: RetrievalLevel,
	options: MemoryRetrievalOptions,
): RetrievalBenchmarkQuality {
	const k = options.limit ?? 6;
	let precisionTotal = 0;
	let recallTotal = 0;
	let reciprocalRankTotal = 0;
	for (const benchmarkCase of cases) {
		const relevant = new Set(benchmarkCase.relevantMemoryIds);
		const selected = memory.retrieve(benchmarkCase.taskKind, benchmarkCase.projectId, benchmarkCase.query, {
			...options,
			profileVersion: `benchmark:${level}:quality:${benchmarkCase.id}`,
		});
		let relevantRetrieved = 0;
		let reciprocalRank = 0;
		for (let index = 0; index < selected.length; index++) {
			if (relevant.has(selected[index]!.entry.id)) {
				relevantRetrieved++;
				if (reciprocalRank === 0) reciprocalRank = 1 / (index + 1);
			}
		}
		precisionTotal += relevantRetrieved / k;
		recallTotal += relevant.size === 0 ? 0 : relevantRetrieved / relevant.size;
		reciprocalRankTotal += reciprocalRank;
	}
	const divisor = Math.max(1, cases.length);
	return {
		labeledCases: cases.length,
		k,
		precisionAtK: rounded(precisionTotal / divisor),
		recallAtK: rounded(recallTotal / divisor),
		meanReciprocalRankAtK: rounded(reciprocalRankTotal / divisor),
	};
}

function rounded(value: number): number {
	return Number(value.toFixed(3));
}

function percentile(values: number[], fraction: number): number {
	return values[Math.max(0, Math.ceil(values.length * fraction) - 1)] ?? 0;
}
