// Measures fixed and phase-aware Context Packet assembly without model calls.

import { arch, cpus, platform, release } from "node:os";
import { performance } from "node:perf_hooks";
import { ContextCompressor } from "./context-compressor.ts";
import { TokenBudgetManager, type ContextBudgetPolicy } from "./context-budget.ts";
import {
	createContextPacket, deriveContextPacket, renderContextPacket, renderContextRequest,
	type ContextBlockInput, type ContextPacket, type ContextPhase,
} from "./context-packet.ts";

export type ContextBenchmarkInput = {
	warmupCount: number;
	sampleCount: number;
	contextScale: number;
	budget: ContextBudgetPolicy;
};

export type ContextBenchmarkScenario = {
	strategy: "fixed" | "phase_aware";
	phase: ContextPhase;
	samples: number;
	targetP95Ms: number;
	p50Ms: number;
	p95Ms: number;
	meetsP95Target: boolean;
	meanInputTokens: number;
	meanSelectedTokens: number;
	meanRenderedCharacters: number;
	meanIncludedBlocks: number;
	meanOmittedBlocks: number;
	meanReusedBlocks: number;
	meanRelevantBlocks: number;
	meanIrrelevantBlocks: number;
	meanContextPrecision: number;
	meanContextRecall: number;
	hardCompressionRate: number;
	overBudgetRate: number;
};

export type ContextBenchmarkReport = {
	schemaVersion: 2;
	createdAt: string;
	environment: { node: string; platform: string; release: string; architecture: string; cpuModel: string; logicalCpuCount: number };
	contextScale: number;
	warmupCount: number;
	sampleCount: number;
	modelCalls: 0;
	qualityEvaluation: "labeled_block_relevance";
	qualityLimit: "Evaluates selected context blocks only; generated answer quality is not measured.";
	budget: ContextBudgetPolicy;
	scenarios: ContextBenchmarkScenario[];
};

type ContextSample = {
	elapsedMs: number;
	inputTokens: number;
	selectedTokens: number;
	renderedCharacters: number;
	includedBlocks: number;
	omittedBlocks: number;
	reusedBlocks: number;
	relevantBlocks: number;
	irrelevantBlocks: number;
	contextPrecision: number;
	contextRecall: number;
	hardCompressed: boolean;
	overBudget: boolean;
};

const PHASES: readonly ContextPhase[] = ["planning", "execution", "testing", "review", "final"];
const TARGET_P95_MS = 50;
const COMPRESSOR = new ContextCompressor();
const BUDGET_MANAGER = new TokenBudgetManager();

/** Compares fixed and phase-aware packet assembly using deterministic synthetic blocks. */
export function runContextBenchmark(input: ContextBenchmarkInput, now = new Date()): ContextBenchmarkReport {
	const scenarios: ContextBenchmarkScenario[] = [];
	for (const phase of PHASES) {
		for (let index = 0; index < input.warmupCount; index++) {
			runSample("fixed", phase, input);
			runSample("phase_aware", phase, input);
		}
		const fixed = Array.from({ length: input.sampleCount }, () => runSample("fixed", phase, input));
		const phaseAware = Array.from({ length: input.sampleCount }, () => runSample("phase_aware", phase, input));
		scenarios.push(summarize("fixed", phase, fixed));
		scenarios.push(summarize("phase_aware", phase, phaseAware));
	}
	const processors = cpus();
	return {
		schemaVersion: 2,
		createdAt: now.toISOString(),
		environment: {
			node: process.version,
			platform: platform(),
			release: release(),
			architecture: arch(),
			cpuModel: processors[0]?.model ?? "unknown",
			logicalCpuCount: processors.length,
		},
		contextScale: input.contextScale,
		warmupCount: input.warmupCount,
		sampleCount: input.sampleCount,
		modelCalls: 0,
		qualityEvaluation: "labeled_block_relevance",
		qualityLimit: "Evaluates selected context blocks only; generated answer quality is not measured.",
		budget: input.budget,
		scenarios,
	};
}

function runSample(strategy: ContextBenchmarkScenario["strategy"], phase: ContextPhase, input: ContextBenchmarkInput): ContextSample {
	const baseInput = baseBlocks(input.contextScale);
	const evidence = phaseEvidence(input.contextScale);
	const allEvidence = Object.values(evidence).flat();
	const expectedSources = new Set([
		...baseKindsFor(phase).map(benchmarkBaseReference),
		...evidence[phase].map(({ sourceRef }) => sourceRef),
	]);
	const started = performance.now();
	const base = createContextPacket({
		sessionId: "context-benchmark",
		phase: "planning",
		profileVersion: "benchmark-profile-v1",
		blocks: baseInput,
	});
	const packet = strategy === "fixed" ?
		createContextPacket({
			sessionId: "context-benchmark",
			phase,
			profileVersion: "benchmark-profile-v1",
			blocks: [...base.blocks, ...allEvidence],
		}) :
		deriveContextPacket(base, {
			phase,
			baseBlockKinds: baseKindsFor(phase),
			blocks: evidence[phase],
		});
	const compressed = COMPRESSOR.compress(packet, {
		availableTokens: Math.max(0, input.budget.maxInputTokens - input.budget.maxOutputTokens - input.budget.safetyMarginTokens),
		softThreshold: 0.7,
		hardThreshold: 0.85,
	});
	const allocated = BUDGET_MANAGER.allocate(compressed, input.budget);
	const renderedSystem = renderContextPacket(allocated);
	const renderedRequest = renderContextRequest(allocated);
	const elapsedMs = performance.now() - started;
	const baseBlockSet = new Set(base.blocks);
	const relevantBlocks = allocated.blocks.filter(({ sourceRef }) => sourceRef !== undefined && expectedSources.has(sourceRef)).length;
	return {
		elapsedMs,
		inputTokens: packet.totalTokenEstimate,
		selectedTokens: allocated.totalTokenEstimate,
		renderedCharacters: (renderedSystem?.length ?? 0) + (renderedRequest?.length ?? 0),
		includedBlocks: allocated.blocks.length,
		omittedBlocks: allocated.budget?.omittedBlocks.length ?? 0,
		reusedBlocks: allocated.blocks.filter((block) => baseBlockSet.has(block)).length,
		relevantBlocks,
		irrelevantBlocks: allocated.blocks.length - relevantBlocks,
		contextPrecision: relevantBlocks / allocated.blocks.length,
		contextRecall: relevantBlocks / expectedSources.size,
		hardCompressed: allocated.compression?.level === "hard",
		overBudget: allocated.budget?.overBudget ?? false,
	};
}

function summarize(
	strategy: ContextBenchmarkScenario["strategy"], phase: ContextPhase, samples: ContextSample[],
): ContextBenchmarkScenario {
	const elapsed = samples.map(({ elapsedMs }) => elapsedMs).toSorted((left, right) => left - right);
	const mean = (select: (sample: ContextSample) => number) =>
		samples.reduce((total, current) => total + select(current), 0) / samples.length;
	const p50Ms = rounded(percentile(elapsed, 0.5));
	const p95Ms = rounded(percentile(elapsed, 0.95));
	return {
		strategy,
		phase,
		samples: samples.length,
		targetP95Ms: TARGET_P95_MS,
		p50Ms,
		p95Ms,
		meetsP95Target: p95Ms <= TARGET_P95_MS,
		meanInputTokens: rounded(mean(({ inputTokens }) => inputTokens)),
		meanSelectedTokens: rounded(mean(({ selectedTokens }) => selectedTokens)),
		meanRenderedCharacters: rounded(mean(({ renderedCharacters }) => renderedCharacters)),
		meanIncludedBlocks: rounded(mean(({ includedBlocks }) => includedBlocks)),
		meanOmittedBlocks: rounded(mean(({ omittedBlocks }) => omittedBlocks)),
		meanReusedBlocks: rounded(mean(({ reusedBlocks }) => reusedBlocks)),
		meanRelevantBlocks: rounded(mean(({ relevantBlocks }) => relevantBlocks)),
		meanIrrelevantBlocks: rounded(mean(({ irrelevantBlocks }) => irrelevantBlocks)),
		meanContextPrecision: rounded(mean(({ contextPrecision }) => contextPrecision)),
		meanContextRecall: rounded(mean(({ contextRecall }) => contextRecall)),
		hardCompressionRate: rounded(mean(({ hardCompressed }) => Number(hardCompressed))),
		overBudgetRate: rounded(mean(({ overBudget }) => Number(overBudget))),
	};
}

function baseBlocks(contextScale: number): ContextBlockInput[] {
	return [
		{ kind: "system_policy", sourceRef: benchmarkBaseReference("system_policy"), content: repeat("系统权限与安全约束。", 12 * contextScale) },
		{ kind: "user_request", sourceRef: benchmarkBaseReference("user_request"), content: repeat("修复仓库中的缓存问题并验证结果。", 16 * contextScale) },
		{ kind: "harness_profile", sourceRef: benchmarkBaseReference("harness_profile"), content: repeat("先分析架构，沿真实调用链验证。", 18 * contextScale) },
		{ kind: "task_state", sourceRef: benchmarkBaseReference("task_state"), content: repeat("任务状态与依赖关系。", 16 * contextScale) },
		{ kind: "skills", sourceRef: benchmarkBaseReference("skills"), content: repeat("已审批的方法技能：先检查入口，再核对调用链。", 12 * contextScale) },
		{ kind: "memories", sourceRef: benchmarkBaseReference("memories"), content: repeat("项目约束：保持接口稳定并补充回归测试。", 32 * contextScale) },
		{ kind: "conversation", sourceRef: benchmarkBaseReference("conversation"), content: repeat("之前的讨论和已完成步骤摘要。", 48 * contextScale) },
	];
}

function phaseEvidence(contextScale: number): Record<ContextPhase, (ContextBlockInput & { sourceRef: string })[]> {
	return {
		planning: [{ kind: "evidence", format: "search-results", sourceRef: "benchmark:evidence:planning:search",
			content: repeatedLines("架构搜索结果", 80 * contextScale) }],
		execution: [{ kind: "evidence", format: "code", sourceRef: "benchmark:evidence:execution:code",
			content: repeat("缓存读取和写入源码上下文。", 280 * contextScale) }],
		testing: [{ kind: "evidence", format: "tool-results", sourceRef: "benchmark:evidence:testing:results",
			content: repeatedLines("测试命令与结果", 70 * contextScale) }],
		review: [
			{ kind: "evidence", format: "code", sourceRef: "benchmark:evidence:review:diff",
				content: repeat("当前修改差异中的代码行。", 240 * contextScale) },
			{ kind: "evidence", format: "log", sourceRef: "benchmark:evidence:review:logs",
				content: repeatedLines("测试日志信息", 100 * contextScale) },
		],
		final: [{ kind: "evidence", format: "structured", sourceRef: "benchmark:evidence:final:summary",
			content: repeat("已验证发现和待处理事项。", 24 * contextScale) }],
	};
}

function benchmarkBaseReference(kind: ContextBlockInput["kind"]): string {
	return `benchmark:base:${kind}`;
}

function baseKindsFor(phase: ContextPhase): readonly ContextBlockInput["kind"][] {
	if (phase === "planning") return ["system_policy", "user_request", "harness_profile", "task_state", "skills", "memories"];
	if (phase === "execution" || phase === "testing") return ["system_policy", "user_request", "harness_profile", "task_state", "skills", "memories"];
	if (phase === "review") return ["system_policy", "user_request", "harness_profile", "task_state", "skills"];
	return ["system_policy", "user_request", "harness_profile", "task_state", "skills", "memories"];
}

function repeat(value: string, count: number): string {
	return value.repeat(count);
}

function repeatedLines(value: string, count: number): string {
	return Array.from({ length: count }, (_, index) => `${value} ${index}`).join("\n");
}

function rounded(value: number): number {
	return Number(value.toFixed(3));
}

function percentile(values: number[], fraction: number): number {
	return values[Math.max(0, Math.ceil(values.length * fraction) - 1)] ?? 0;
}
