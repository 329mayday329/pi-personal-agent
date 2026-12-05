// Learns repository analysis policies from reviewed runs and compares them on fresh fixed-source tasks.

import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runAdaptiveWorkflow } from "./adaptive-workflow.ts";
import { applyContextPolicy, contextFor, memoryContextFor, skillContextFor } from "./context-engine.ts";
import type { ContextPacketMetadata } from "./context-packet.ts";
import { applyContextProfilePolicy } from "./context-profile-policy.ts";
import { createContextPacket, renderContextPacket, renderContextRequest } from "./context-packet.ts";
import type { EvolutionEngine } from "./evolution-engine.ts";
import { DEFAULT_MEMORY_TOKEN_BUDGET, javaResearchFromConfig, type HarnessProfileConfig, mergeProfileConfigs } from "./harness-profile.ts";
import { type ExperimentInput, grade, REPLY_FORMAT, type ResearchTaskKind } from "./java-context-experiment.ts";
import type { MemoryEngine } from "./memory-engine.ts";
import type { EvaluationRuntime } from "./pi-runtime.ts";
import { RunTrace, taskFingerprint, type RetrievalTrace, type RunStep } from "./run-trace.ts";
import { routeMemoryRetrieval } from "./retrieval-router.ts";
import { ConcurrentWork, resolvePolicy } from "./runtime-policy.ts";
import { type ModelUsage, REPO_READ, REPO_SEARCH, type TurnTools, toolError } from "./runtime-tools.ts";
import { ToolRouter } from "./tool-router.ts";
import type { Trajectory, TrajectoryStore } from "./trajectory-store.ts";

type Arm = "baseline" | "candidate";
type Quality = ReturnType<typeof grade>;
type EvaluationContext = {
	instructions: string;
	message: string;
	inputTokenEstimate: number;
	selectedTokenEstimate: number;
	omittedBlockCount: number;
	compressionLevel: "none" | "soft" | "hard";
};
type PolicyMetrics = Quality & {
	toolCalls: number; failedTools: number; peakToolConcurrency: number; elapsedMs: number; tokens: number | null; costUsd: number | null;
	context: Pick<EvaluationContext, "inputTokenEstimate" | "selectedTokenEstimate" | "omittedBlockCount" | "compressionLevel">;
};
export type PolicyExperiment = {
	id: string; taskKind: ResearchTaskKind; revision: string; provider: string; model: string;
	tasks: { id: string; baseline: PolicyMetrics; candidate: PolicyMetrics }[];
};

export class PolicyEvolution {
	readonly #evolution: EvolutionEngine;
	readonly #trajectories: TrajectoryStore;
	readonly #memory: MemoryEngine;
	readonly #repository: (projectId: string) => ToolRouter | undefined;
	readonly #run: EvaluationRuntime;
	readonly #running = new Set<string>();

	constructor(
		evolution: EvolutionEngine, trajectories: TrajectoryStore, memory: MemoryEngine,
		repository: (projectId: string) => ToolRouter | undefined, run: EvaluationRuntime,
	) {
		this.#evolution = evolution;
		this.#trajectories = trajectories;
		this.#memory = memory;
		this.#repository = repository;
		this.#run = run;
	}

	async propose(input: ExperimentInput) {
		const { projectId, taskKind } = input;
		const repository = this.#repository(projectId);
		if (!repository) return { kind: "source_unavailable" } as const;
		const runKey = `${projectId}\0${taskKind}`;
		if (this.#running.has(runKey)) return { kind: "busy" } as const;
		const reviewed = new Map<string, Trajectory>();
		for (const run of this.#trajectories.reviewedRuns(taskKind, 100)) {
			if (run.profileSnapshot?.projectId === projectId && run.outcome === "completed" &&
				run.taskFingerprint !== undefined && !reviewed.has(run.taskFingerprint)) reviewed.set(run.taskFingerprint, run);
		}
		const reviewedCases = new Set([...reviewed.values()].map(({ caseId }) => caseId));
		if (input.tasks.some(({ id, message }) => reviewedCases.has(id) || reviewed.has(taskFingerprint(message)))) {
			return { kind: "task_overlap" } as const;
		}
		const training = [...reviewed.values()].slice(0, 30);
		if (training.length < 3) return { kind: "insufficient_evidence", reviewed: training.length } as const;
		const preferences = taskKind === "java-research" ? this.#memory.getJavaResearch() : null;
		const baseline = this.#evolution.resolve(taskKind, preferences, projectId, Date.now());
		const changes = learnPolicy(baseline.config, training);
		if (Object.keys(changes).length === 0) return { kind: "unchanged" } as const;
		this.#running.add(runKey);
		try {
			const result = await this.#compare(input, repository, baseline.config, mergeProfileConfigs([baseline.config, changes]));
			if (result.kind !== "evaluated") return result;
			const candidate = this.#evolution.proposePolicy(projectId, taskKind, baseline, changes, training.map(({ id }) => id),
				result.experiment, result.passed, Date.now());
			return candidate === undefined ? { kind: "base_changed" } as const :
				{ kind: result.passed ? "proposed" : "rejected", candidate } as const;
		} finally {
			this.#running.delete(runKey);
		}
	}

	async #compare(input: ExperimentInput, repository: ToolRouter, baseline: HarnessProfileConfig, candidate: HarnessProfileConfig) {
		const { taskKind, revision, provider, model, projectId } = input;
		const modelId = { provider, model };
		const experiment: PolicyExperiment = { id: randomUUID(), taskKind, revision, provider, model, tasks: [] };
		const configs = { baseline, candidate };
		const repositoryTools = repository.repositoryTools();
		const prepared = [];
		for (const task of input.tasks) {
			const files = await repository.filesAtRevision(revision, task.sources).catch(() => undefined);
			if (!files) return { kind: "source_unavailable" } as const;
			const byPath = new Map(files.map(({ path, content }) => [path, content.split(/\r?\n/)]));
			if (task.expected.some(({ path, line, sourceText }) => !byPath.get(path)?.[line - 1]?.includes(sourceText))) {
				return { kind: "invalid_evidence" } as const;
			}
			const context = (config: HarnessProfileConfig): EvaluationContext => {
				const { memoryRanking, memoryLimit = 6, memoryTokenBudget = DEFAULT_MEMORY_TOKEN_BUDGET } = config.context ?? {};
				const retrieval = routeMemoryRetrieval(taskKind, task.message, projectId, config.context?.retrievalDepth);
				const memories = memoryLimit === 0 ? [] :
					this.#memory.longTerm.retrieve(taskKind, projectId, task.message,
						{
							ranking: memoryRanking, limit: memoryLimit, maxTokens: memoryTokenBudget,
						candidateLimit: retrieval.candidateLimit, memoryScope: retrieval.scope,
						memoryKind: retrieval.memoryKind, mmrLambda: retrieval.mmrLambda,
						});
				const preferences = taskKind === "java-research"
					? this.#memory.getJavaResearch() ?? javaResearchFromConfig(config) : null;
				const instructions = applyContextPolicy(contextFor(taskKind, preferences, memoryRanking), config,
					resolvePolicy(config, repositoryTools).tools);
				const entries = memories.map(({ entry }) => entry);
				const memoryContent = memoryContextFor(entries);
				const skillContent = skillContextFor(entries);
				const sourcePacket = createContextPacket({
					sessionId: "policy-evaluation",
					phase: "execution",
					blocks: [
						{ kind: "system_policy", content: `${instructions ?? ""}\n\n${REPLY_FORMAT}` },
						{ kind: "user_request", content: task.message },
						...(memoryContent === undefined ? [] : [{ kind: "memories" as const, content: memoryContent }]),
						...(skillContent === undefined ? [] : [{ kind: "skills" as const, content: skillContent }]),
					],
				});
				const packet = applyContextProfilePolicy(sourcePacket, config);
				return {
					instructions: renderContextPacket(packet) ?? "",
					message: renderContextRequest(packet) ?? task.message,
					inputTokenEstimate: sourcePacket.totalTokenEstimate,
					selectedTokenEstimate: packet.totalTokenEstimate,
					omittedBlockCount: packet.budget?.omittedBlocks.length ?? 0,
					compressionLevel: packet.compression?.level ?? "none",
				};
			};
			prepared.push({ task, files, contexts: { baseline: context(baseline), candidate: context(candidate) } });
		}
		for (const [index, { task, files, contexts }] of prepared.entries()) {
			const temp = await mkdtemp(join(tmpdir(), "personal-policy-"));
			try {
				for (const { path, content } of files) {
					const destination = join(temp, path);
					await mkdir(dirname(destination), { recursive: true });
					await writeFile(destination, content, { flag: "wx" });
				}
				const repoTools = new ToolRouter(await realpath(temp)).repositoryTools();
				const execute = async (arm: Arm): Promise<PolicyMetrics> => {
					const config = configs[arm];
					const policy = resolvePolicy(config, repoTools);
					const context = contexts[arm];
					const gate = new ConcurrentWork(policy.maxParallel);
					const usage: ModelUsage[] = [];
					const sample = (value: ModelUsage) => usage.push(value);
					let calls = 0;
					let failed = 0;
					const tools: TurnTools | undefined = policy.tools.length === 0 ? undefined : {
						names: policy.tools,
						invoke: async (name, args) => {
							if (!policy.tools.includes(name) || (policy.maxToolCalls !== null && calls >= policy.maxToolCalls)) {
								return toolError("本轮工具未授权或调用预算已用完。");
							}
							calls++;
							const result = await gate.run(() => repoTools.invoke(name, args));
							if (result.isError) failed++;
							return result;
						},
					};
					const start = performance.now();
					let reply: string;
					if (policy.planningMode === "adaptive") {
						let modelFailed = false;
						const report = await runAdaptiveWorkflow(({ message, context, tools, usage, signal }) =>
							this.#run(modelId, message, context, (value) => { sample(value); usage(value); }, tools, signal).catch((error: unknown) => {
								modelFailed = true;
								throw error;
							}),
							context.message, context.instructions, tools, [], policy, new RunTrace([], []));
						if (modelFailed) throw new Error("policy_evaluation_model_failed");
						reply = await this.#run(modelId, `${context.message}\n\n已核验结果（资料）\n${JSON.stringify(report)}`, context.instructions, sample);
					} else {
						reply = await this.#run(modelId, context.message, context.instructions, sample, tools);
					}
					return {
						...grade(reply, task.expected), toolCalls: calls, failedTools: failed, peakToolConcurrency: gate.peak,
						context: {
							inputTokenEstimate: context.inputTokenEstimate,
							selectedTokenEstimate: context.selectedTokenEstimate,
							omittedBlockCount: context.omittedBlockCount,
							compressionLevel: context.compressionLevel,
						},
						elapsedMs: Math.round(performance.now() - start),
						tokens: usage.length ? usage.reduce((total, value) => total + value.tokens, 0) : null,
						costUsd: usage.length && usage.every(({ costUsd }) => costUsd !== null)
							? usage.reduce((total, value) => total + (value.costUsd ?? 0), 0) : null,
					};
				};
				const first: Arm = index % 2 === 0 ? "baseline" : "candidate";
				const second: Arm = first === "baseline" ? "candidate" : "baseline";
				const a = await execute(first);
				const b = await execute(second);
				experiment.tasks.push({ id: task.id, baseline: first === "baseline" ? a : b, candidate: first === "candidate" ? a : b });
			} finally {
				await rm(temp, { recursive: true, force: true });
			}
		}
		const noRegression = experiment.tasks.every(({ baseline, candidate }) =>
			candidate.evidenceHits >= baseline.evidenceHits && candidate.factHits >= baseline.factHits &&
			candidate.extraCitations <= baseline.extraCitations && (!baseline.success || candidate.success));
		const qualityGain = experiment.tasks.some(({ baseline, candidate }) =>
			candidate.evidenceHits > baseline.evidenceHits || candidate.factHits > baseline.factHits ||
			candidate.extraCitations < baseline.extraCitations);
		const savedCalls = experiment.tasks.reduce((sum, { baseline, candidate }) => sum + baseline.toolCalls - candidate.toolCalls, 0);
		const savedContextTokens = experiment.tasks.reduce((sum, { baseline, candidate }) =>
			sum + baseline.context.selectedTokenEstimate - candidate.context.selectedTokenEstimate, 0);
		const everyCandidateSucceeded = experiment.tasks.every(({ candidate }) => candidate.success);
		return { kind: "evaluated", experiment, passed: noRegression && (qualityGain || (savedCalls > 0 &&
			everyCandidateSucceeded) || (savedContextTokens > 0 && everyCandidateSucceeded)) } as const;
	}
}

function learnPolicy(baseline: HarnessProfileConfig, runs: Trajectory[]): HarnessProfileConfig {
	const config: HarnessProfileConfig = {};
	const missingEvidenceRuns = runs.filter(({ review }) => review?.missingEvidence);
	const missing = missingEvidenceRuns.length;
	if (missing >= 2 && missing * 2 >= runs.length && baseline.context?.memoryRanking !== "source-first") {
		config.context = { memoryRanking: "source-first", evidenceOrder: ["source-files", "call-chain", "architecture"] };
	}
	const memoryTokenBudget = baseline.context?.memoryTokenBudget ?? DEFAULT_MEMORY_TOKEN_BUDGET;
	const repeatedMissingEvidence = missing >= 2 && missing * 2 >= runs.length;
	if (repeatedMissingEvidence && memoryTokenBudget < 32_000) {
		const saturated = missingEvidenceRuns.filter(({ run }) => {
			const selectedTokens = retrievalOf(run)?.selectedTokenEstimate;
			return selectedTokens !== undefined && selectedTokens > 0 && selectedTokens >= memoryTokenBudget * 0.9;
		}).length;
		if (saturated >= 2 && saturated * 2 >= missing) {
			config.context = { ...config.context, memoryTokenBudget: Math.min(memoryTokenBudget + 512, 32_000) };
		}
	} else if (!repeatedMissingEvidence && memoryTokenBudget > 512) {
		const acceptedRuns = runs.filter(({ review }) => review?.outcome === "accepted" &&
			!review.missingEvidence && review.corrections === 0);
		const saturated = acceptedRuns.filter(({ run }) => {
			const retrieval = retrievalOf(run);
			return retrieval?.reason === "task_default" && retrieval.selectedTokenEstimate !== undefined &&
				retrieval.selectedTokenEstimate >= memoryTokenBudget * 0.9;
		}).length;
		if (acceptedRuns.length >= 2 && acceptedRuns.length * 2 >= runs.length &&
			saturated >= 2 && saturated * 2 >= acceptedRuns.length) {
			config.context = { ...config.context, memoryTokenBudget: memoryTokenBudget - 512 };
		}
	}
	const retrievalDepth = baseline.context?.retrievalDepth ?? "L2";
	if (retrievalDepth === "L2" && missing >= 2 && missing * 2 >= runs.length) {
		const underfilled = missingEvidenceRuns.filter(({ run }) => {
			const retrieval = retrievalOf(run);
			return retrieval?.reason === "task_default" && retrieval.level === "L2" &&
				retrieval.selectedTokenEstimate !== undefined && retrieval.selectedTokenEstimate > 0 &&
				retrieval.selectedTokenEstimate < memoryTokenBudget * 0.9;
		}).length;
		if (underfilled >= 2 && underfilled * 2 >= missing) {
			config.context = { ...config.context, retrievalDepth: "L3" };
		}
	}
	const hasOtherRetrievalChange = config.context?.memoryRanking !== undefined ||
		config.context?.memoryTokenBudget !== undefined || config.context?.retrievalDepth !== undefined;
	if (!hasOtherRetrievalChange) {
		const memoryLimit = baseline.context?.memoryLimit ?? 6;
		if (memoryLimit < 6 && missing >= 2 && missing * 2 >= runs.length) {
			const fullSelections = missingEvidenceRuns.filter(({ run }) => {
				const retrieval = retrievalOf(run);
				return retrieval?.reason === "task_default" && retrieval.selectedCount === memoryLimit &&
					retrieval.selectedTokenEstimate !== undefined && retrieval.selectedTokenEstimate > 0 &&
					retrieval.selectedTokenEstimate < memoryTokenBudget * 0.9;
			}).length;
			if (fullSelections >= 2 && fullSelections * 2 >= missing) {
				config.context = { ...config.context, memoryLimit: memoryLimit + 1 };
			}
		} else if (memoryLimit > 1) {
			const acceptedRuns = runs.filter(({ review }) => review?.outcome === "accepted" &&
				!review.missingEvidence && review.corrections === 0);
			const fullSelections = acceptedRuns.filter(({ run }) => {
				const retrieval = retrievalOf(run);
				return retrieval?.reason === "task_default" && retrieval.selectedCount === memoryLimit &&
					(retrieval.selectedTokenEstimate ?? 0) > 0;
			}).length;
			if (acceptedRuns.length >= 2 && acceptedRuns.length * 2 >= runs.length &&
				fullSelections >= 2 && fullSelections * 2 >= acceptedRuns.length) {
				config.context = { ...config.context, memoryLimit: memoryLimit - 1 };
			}
		}
	}
	const maxInputTokens = baseline.context?.maxInputTokens;
	if (!hasOtherRetrievalChange && config.context?.memoryLimit === undefined && !repeatedMissingEvidence && maxInputTokens !== undefined) {
		const acceptedRuns = runs.filter(({ review }) => review?.outcome === "accepted" &&
			!review.missingEvidence && review.corrections === 0);
		const pressuredRuns = acceptedRuns.filter(({ run }) => contextBudgetPressureOf(run, maxInputTokens)).length;
		const minimumInputTokens = (baseline.context?.maxOutputTokens ?? 0) + (baseline.context?.safetyMargin ?? 2_000);
		const nextInputTokens = Math.max(minimumInputTokens + 1, maxInputTokens - 512);
		if (acceptedRuns.length >= 2 && acceptedRuns.length * 2 >= runs.length &&
			pressuredRuns >= 2 && pressuredRuns * 2 >= acceptedRuns.length && nextInputTokens < maxInputTokens) {
			config.context = { ...config.context, maxInputTokens: nextInputTokens };
		}
	}
	const corrections = runs.filter(({ review }) => (review?.corrections ?? 0) > 0).length;
	if (corrections >= 2 && baseline.planning?.mode !== "adaptive" && baseline.planning?.mode !== "guided") {
		config.planning = { mode: "guided" };
	}
	const failedReads = runs.filter(({ toolCalls }) => toolCalls?.some(({ name, outcome }) => name === REPO_READ && outcome === "failed")).length;
	if (failedReads >= 2 && baseline.toolRouting?.preferredTools?.[0] !== REPO_SEARCH &&
		(baseline.toolRouting?.allowedTools?.includes(REPO_SEARCH) ?? true)) {
		config.toolRouting = { preferredTools: [REPO_SEARCH, REPO_READ] };
	}
	const independent = runs.filter(({ run }) => run?.steps.some((step) =>
		step.kind === "plan" && step.tasks.filter(({ dependsOn }) => dependsOn.length === 0).length >= 2)).length;
	if (independent >= 2 && baseline.workflow?.execution !== "parallel") {
		config.workflow = { execution: "parallel", maxParallel: 2 };
	}
	return config;
}

function retrievalOf(run: Trajectory["run"]): RetrievalTrace | undefined {
	const context = run?.steps.find((step): step is Extract<RunStep, { kind: "context" }> => step.kind === "context");
	return context?.retrieval;
}

function contextBudgetPressureOf(run: Trajectory["run"], maxInputTokens: number): boolean {
	const context = run?.steps.find((step): step is Extract<RunStep, { kind: "context" }> => step.kind === "context");
	if (context === undefined) return false;
	const isPressured = (packet: ContextPacketMetadata | undefined): boolean =>
		packet?.budget?.maxInputTokens === maxInputTokens && packet.budget.availableTokens > 0 &&
		packet.budget.usedTokens >= packet.budget.availableTokens * 0.9;
	return isPressured(context.packet) || (context.phasePackets?.some(isPressured) ?? false);
}
