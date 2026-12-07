// Runs isolated benchmark arms through the production workflow and compares them with H0.

import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { EvolutionEngine } from "./evolution-engine.ts";
import type { HarnessProfileConfig } from "./harness-profile.ts";
import { DEFAULT_MEMORY_TOKEN_BUDGET, mergeProfileConfigs } from "./harness-profile.ts";
import { MemoryEngine } from "./memory-engine.ts";
import type { MemoryDraft } from "./long-term-memory.ts";
import type { EvaluationRuntime } from "./pi-runtime.ts";
import { SessionManager } from "./session-manager.ts";
import { ToolRouter } from "./tool-router.ts";
import { TrajectoryStore } from "./trajectory-store.ts";
import { createWorkflow } from "./workflow-manager.ts";
import type {
	AgentTaskBenchmarkSuite,
	BenchmarkSplit,
	PinnedSourceSnapshot,
} from "./agent-task-evaluator.ts";
import {
	runAgentTaskBenchmark,
	selectAgentTaskCases,
	summarizeAgentTaskExecutionAttempts,
	taskMessage,
} from "./agent-task-execution.ts";
import type {
	AgentTaskExecutionAttempt,
	AgentTaskExecutionInput,
	AgentTaskExecutionSummary,
} from "./agent-task-execution.ts";
import type { AgentTaskAnswerArtifact, AgentTaskEvaluationReport, AgentTaskPinnedProjectSnapshot } from "./agent-task-suite-runner.ts";
import { evaluateAgentTaskSuite } from "./agent-task-suite-runner.ts";
import type { DelegateRuntime } from "./adaptive-workflow.ts";
import type { ModelUsage, ToolTrace } from "./runtime-tools.ts";
import { REPO_READ, REPO_SEARCH } from "./runtime-tools.ts";

export type AgentTaskHarnessArmId = "H0" | "H1" | "H2" | "H3" | "H4" | "H5";

export type AgentTaskHarnessArm = {
	id: Exclude<AgentTaskHarnessArmId, "H0">;
	name: string;
	profile: HarnessProfileConfig;
};

export type AgentTaskHarnessAttempt = AgentTaskExecutionAttempt & {
	armId: AgentTaskHarnessArmId;
	profileVersion: string | null;
};

export type AgentTaskHarnessTrial = {
	armId: AgentTaskHarnessArmId;
	repetition: number;
	answerArtifact: AgentTaskAnswerArtifact;
	evaluation: AgentTaskEvaluationReport;
};

export type AgentTaskHarnessExecutionReport = {
	metadata: {
		suiteId: string;
		suiteVersion: string;
		suiteOrigin: AgentTaskBenchmarkSuite["origin"];
		split: BenchmarkSplit;
		runId: string;
		provider: string;
		model: string;
		repetitions: number;
		taskFamilyId: string | null;
		caseIds: readonly string[];
		sourceRevisions: readonly { projectId: string; revision: string }[];
		fixedToolPermissions: readonly string[];
		fixedMaxToolCalls: number;
		arms: readonly { id: AgentTaskHarnessArmId; name: string; profileVersion: string | null }[];
	};
	attempts: readonly AgentTaskHarnessAttempt[];
	trials: readonly AgentTaskHarnessTrial[];
	summaryByArm: Record<AgentTaskHarnessArmId, AgentTaskExecutionSummary>;
};

type HarnessCaseExecution =
	| { kind: "completed"; answer: string; profileVersion: string; elapsedMs: number; usage: readonly ModelUsage[]; toolCalls: readonly ToolTrace[] }
	| { kind: "failed"; profileVersion: string; elapsedMs: number; usage: readonly ModelUsage[]; toolCalls: readonly ToolTrace[] };

const FIXED_TOOL_PERMISSIONS = [REPO_SEARCH, REPO_READ] as const;
const FIXED_MAX_TOOL_CALLS = 24;
const MAX_PROFILE_PARALLELISM = 4;
const H2_PROFILE: HarnessProfileConfig = {
	context: { memoryLimit: 6, memoryTokenBudget: DEFAULT_MEMORY_TOKEN_BUDGET, retrievalDepth: "L2" },
};
const H4_PROFILE: HarnessProfileConfig = {
	context: {
		maxInputTokens: 15_000, maxOutputTokens: 2_000, safetyMargin: 1_000,
		compressionSoftThreshold: 0.7, compressionHardThreshold: 0.85,
	},
};

/** Builds the fixed H1–H4 ablations and merges the supplied H5 candidate profile. */
export function agentTaskHarnessArms(candidate: HarnessProfileConfig): readonly AgentTaskHarnessArm[] {
	const h2 = mergeProfileConfigs([H2_PROFILE]);
	const h3 = mergeProfileConfigs([h2, { planning: { mode: "adaptive" } }]);
	const h4 = mergeProfileConfigs([h3, H4_PROFILE]);
	return [
		{ id: "H1", name: "Harness without memory injection", profile: { context: { memoryLimit: 0, memoryTokenBudget: 0 } } },
		{ id: "H2", name: "Harness with fixed memory fixtures", profile: h2 },
		{ id: "H3", name: "Fixed memory with adaptive planning", profile: h3 },
		{ id: "H4", name: "Memory, budgeted context, and adaptive planning", profile: h4 },
		{ id: "H5", name: "H4 with candidate Harness Profile", profile: evaluationPolicy(mergeProfileConfigs([h4, candidate])) },
	].map(({ id, name, profile }) => ({ id, name, profile: evaluationPolicy(profile) }));
}

/** Runs H0–H5 with matched tasks, repetitions, model, read-only tools, and isolated local state. */
export async function runAgentTaskHarnessBenchmark(
	suite: AgentTaskBenchmarkSuite,
	input: AgentTaskExecutionInput,
	snapshots: readonly AgentTaskPinnedProjectSnapshot[],
	runtime: EvaluationRuntime,
	memoryFixtures: readonly MemoryDraft[],
	candidateProfile: HarnessProfileConfig,
): Promise<AgentTaskHarnessExecutionReport> {
	const tasks = selectAgentTaskCases(suite, input.split, input.taskFamilyId);
	if (tasks.some(({ taskKind, category }) => taskKind !== "repo-research" || category === "cross-session-memory")) {
		throw new Error("harness_benchmark_requires_repository_research_cases");
	}
	const baseline = await runAgentTaskBenchmark(suite,
		{ ...input, maxToolCalls: FIXED_MAX_TOOL_CALLS }, snapshots, runtime);
	const arms = agentTaskHarnessArms(candidateProfile);
	const sourceDirectory = await mkdtemp(join(tmpdir(), "personal-agent-harness-eval-"));
	try {
		return await runHarnessArms(suite, input, snapshots, runtime, memoryFixtures, baseline, arms, sourceDirectory);
	} finally {
		await rm(sourceDirectory, { recursive: true, force: true });
	}
}

async function runHarnessArms(
	suite: AgentTaskBenchmarkSuite,
	input: AgentTaskExecutionInput,
	snapshots: readonly AgentTaskPinnedProjectSnapshot[],
	runtime: EvaluationRuntime,
	memoryFixtures: readonly MemoryDraft[],
	baseline: Awaited<ReturnType<typeof runAgentTaskBenchmark>>,
	arms: readonly AgentTaskHarnessArm[],
	sourceDirectory: string,
): Promise<AgentTaskHarnessExecutionReport> {
	const tasks = selectAgentTaskCases(suite, input.split, input.taskFamilyId);
	const executionSuite: AgentTaskBenchmarkSuite = { ...suite, cases: tasks };
	const repositories = await materializeRepositories(sourceDirectory, tasks, snapshots);
	const runId = randomUUID();
	const attempts: AgentTaskHarnessAttempt[] = baseline.attempts.map((attempt) => ({
		...attempt, armId: "H0", profileVersion: null,
	}));
	const trials: AgentTaskHarnessTrial[] = baseline.trials.map((trial) => ({ armId: "H0", ...trial }));
	const summaries: Record<AgentTaskHarnessArmId, AgentTaskExecutionSummary> = {
		H0: baseline.summary,
		H1: summarizeAgentTaskExecutionAttempts([]),
		H2: summarizeAgentTaskExecutionAttempts([]),
		H3: summarizeAgentTaskExecutionAttempts([]),
		H4: summarizeAgentTaskExecutionAttempts([]),
		H5: summarizeAgentTaskExecutionAttempts([]),
	};
	const armMetadata: { id: AgentTaskHarnessArmId; name: string; profileVersion: string | null }[] = [
		{ id: "H0", name: "External Repository Research baseline", profileVersion: null },
	];
	for (const arm of arms) {
		const armAttempts: AgentTaskHarnessAttempt[] = [];
		for (let repetition = 1; repetition <= input.repetitions; repetition++) {
			const answers: AgentTaskAnswerArtifact["answers"][number][] = [];
			for (const benchmark of tasks) {
				const source = snapshots.find(({ projectId, snapshot }) =>
					projectId === benchmark.projectId && snapshot.revision === benchmark.revision);
				if (source === undefined) {
					const hasProject = snapshots.some(({ projectId }) => projectId === benchmark.projectId);
					armAttempts.push(invalidAttempt(arm.id, benchmark, repetition,
						hasProject ? "revision_mismatch" : "source_snapshot_missing"));
					continue;
				}
				const repository = repositories.get(snapshotKey(benchmark.projectId, benchmark.revision));
				if (repository === undefined) throw new Error("harness_snapshot_not_materialized");
				const started = performance.now();
				try {
					const result = await executeHarnessCase(benchmark, repository, input, runtime,
						arm.profile, memoryFixtures);
					const attempt: AgentTaskHarnessAttempt = {
						...executionAttempt(benchmark, input.split, repetition, result),
						armId: arm.id,
						profileVersion: result.profileVersion,
					};
					armAttempts.push(attempt);
					if (result.kind === "completed") answers.push({ caseId: benchmark.id, answer: result.answer });
				} catch {
					armAttempts.push({
						caseId: benchmark.id, projectId: benchmark.projectId, category: benchmark.category,
						difficulty: benchmark.difficulty, split: benchmark.split, repetition, armId: arm.id,
						profileVersion: `${arm.id}:isolated-profile`, status: "failed", errorCode: "agent_execution_failed",
						elapsedMs: Math.round(performance.now() - started), tokens: null, costUsd: null,
						costSource: "unavailable", toolCalls: 0, toolFailures: 0, toolBudgetRejections: null, toolElapsedMs: 0,
					});
				}
			}
			const answerArtifact: AgentTaskAnswerArtifact = {
				suiteId: suite.id, suiteVersion: suite.version, split: input.split,
				runId: `${runId}-${arm.id}-rep-${repetition}`, provider: input.provider, model: input.model,
				profileVersion: `${arm.id}:isolated-profile`, answers,
			};
			trials.push({ armId: arm.id, repetition, answerArtifact,
				evaluation: evaluateAgentTaskSuite(executionSuite, answerArtifact, snapshots) });
		}
		attempts.push(...armAttempts);
		summaries[arm.id] = summarizeAgentTaskExecutionAttempts(armAttempts);
		armMetadata.push({ id: arm.id, name: arm.name, profileVersion: `${arm.id}:isolated-profile` });
	}
	return {
		metadata: {
			suiteId: suite.id, suiteVersion: suite.version, suiteOrigin: suite.origin, split: input.split,
			runId, provider: input.provider, model: input.model, repetitions: input.repetitions,
			taskFamilyId: input.taskFamilyId ?? null, caseIds: tasks.map(({ id }) => id),
			sourceRevisions: sourceRevisionsFor(tasks, snapshots),
			fixedToolPermissions: FIXED_TOOL_PERMISSIONS, fixedMaxToolCalls: FIXED_MAX_TOOL_CALLS, arms: armMetadata,
		},
		attempts,
		trials,
		summaryByArm: summaries,
	};
}

async function executeHarnessCase(
	benchmark: AgentTaskBenchmarkSuite["cases"][number],
	repository: ToolRouter,
	input: AgentTaskExecutionInput,
	runtime: EvaluationRuntime,
	profile: HarnessProfileConfig,
	memoryFixtures: readonly MemoryDraft[],
): Promise<HarnessCaseExecution> {
	const usage: ModelUsage[] = [];
	let memory: MemoryEngine | undefined;
	let trajectories: TrajectoryStore | undefined;
	let evolution: EvolutionEngine | undefined;
	let sessions: SessionManager | undefined;
	try {
		memory = new MemoryEngine(":memory:");
		trajectories = new TrajectoryStore(":memory:");
		evolution = new EvolutionEngine(":memory:", trajectories);
		const profileRecord = evolution.saveProfile(
			{ kind: "project-task", projectId: benchmark.projectId, taskKind: "repo-research" }, profile, null, Date.now(),
		);
		if (profileRecord === undefined) throw new Error("harness_profile_install_failed");
		for (const fixture of memoryFixtures) memory.longTerm.add(fixture, Date.now(), "隔离评测固定记忆 Fixture");
		const projects = new Map([[benchmark.projectId, repository]]);
		const collectUsage = (sample: ModelUsage) => usage.push(sample);
		const sessionManager = new SessionManager(":memory:", async (_sessionId, message, context, tools, onUsage) =>
			runtime(input, message, context ?? "", (sample) => {
				collectUsage(sample);
				onUsage?.(sample);
			}, tools));
		sessions = sessionManager;
		const delegate: DelegateRuntime = (request) => runtime(
			input, request.message, request.context, (sample) => {
				collectUsage(sample);
				request.usage(sample);
			}, request.tools, request.signal,
		);
		const execute = createWorkflow(sessionManager, memory, trajectories, evolution, undefined, undefined, undefined, projects, delegate);
		const sessionId = sessionManager.create();
		const started = performance.now();
		const profileVersion = `${profileRecord.profile.profileId}@${profileRecord.profile.version}`;
		let result;
		try {
			result = await execute(sessionId, {
				message: taskMessage(benchmark), taskKind: "repo-research", projectId: benchmark.projectId,
				sourcePaths: [], caseId: benchmark.id,
			});
		} catch {
			return failedCase(profileVersion, started, usage, trajectories.recent(1)[0]?.toolCalls ?? []);
		}
		const toolCalls = trajectories.get(result.traceId)?.toolCalls ?? [];
		if (result.kind !== "completed") return failedCase(profileVersion, started, usage, toolCalls);
		return {
			kind: "completed",
			answer: result.reply,
			profileVersion,
			elapsedMs: Math.round(performance.now() - started),
			usage,
			toolCalls,
		};
	} finally {
		sessions?.close();
		evolution?.close();
		trajectories?.close();
		memory?.close();
	}
}

function failedCase(
	profileVersion: string,
	started: number,
	usage: readonly ModelUsage[],
	toolCalls: readonly ToolTrace[],
): HarnessCaseExecution {
	return { kind: "failed", profileVersion, elapsedMs: Math.round(performance.now() - started), usage, toolCalls };
}

function invalidAttempt(
	armId: Exclude<AgentTaskHarnessArmId, "H0">,
	benchmark: AgentTaskBenchmarkSuite["cases"][number],
	repetition: number,
	errorCode: "source_snapshot_missing" | "revision_mismatch",
): AgentTaskHarnessAttempt {
	return {
		caseId: benchmark.id, projectId: benchmark.projectId, category: benchmark.category,
		difficulty: benchmark.difficulty, split: benchmark.split, repetition, armId,
		profileVersion: `${armId}:isolated-profile`, status: "invalid_benchmark", errorCode,
		elapsedMs: 0, tokens: null, costUsd: null, costSource: "unavailable", toolCalls: 0, toolFailures: 0, toolElapsedMs: 0,
		toolBudgetRejections: 0,
	};
}

function executionAttempt(
	benchmark: AgentTaskBenchmarkSuite["cases"][number],
	split: BenchmarkSplit,
	repetition: number,
	result: HarnessCaseExecution,
): AgentTaskExecutionAttempt {
	const costSources = new Set(result.usage.map(({ costSource }) => costSource));
	const tokens = result.usage.length === 0 ? null : result.usage.reduce((total, sample) => total + sample.tokens, 0);
	const cost = result.usage.length === 0 || result.usage.some(({ costUsd }) => costUsd === null)
		? null
		: result.usage.reduce((total, sample) => total + (sample.costUsd ?? 0), 0);
	const toolCalls = result.toolCalls;
	const completed = result.kind === "completed";
	return {
		caseId: benchmark.id, projectId: benchmark.projectId, category: benchmark.category,
		difficulty: benchmark.difficulty, split, repetition, status: completed ? "completed" : "failed",
		errorCode: completed ? null : "agent_execution_failed",
		elapsedMs: result.elapsedMs, tokens, costUsd: cost === null ? null : Number(cost.toFixed(6)),
		costSource: costSources.size === 0 || costSources.has("unavailable") ? "unavailable"
			: costSources.size > 1 ? "mixed" : costSources.values().next().value ?? "unavailable",
		toolCalls: toolCalls.length,
		toolFailures: toolCalls.filter(({ outcome }) => outcome === "failed").length,
		toolBudgetRejections: null,
		toolElapsedMs: toolCalls.reduce((total, call) => total + call.elapsedMs, 0),
	};
}

function evaluationPolicy(profile: HarnessProfileConfig): HarnessProfileConfig {
	const config = mergeProfileConfigs([profile]);
	return {
		...config,
		toolRouting: {
			...config.toolRouting,
			allowedTools: [...FIXED_TOOL_PERMISSIONS],
			maxCalls: FIXED_MAX_TOOL_CALLS,
		},
		workflow: {
			...config.workflow,
			maxParallel: Math.min(MAX_PROFILE_PARALLELISM, Math.max(1, config.workflow?.maxParallel ?? 1)),
		},
	};
}

async function writeSnapshot(root: string, snapshot: PinnedSourceSnapshot): Promise<void> {
	await mkdir(root, { recursive: true });
	for (const [path, content] of snapshot.files) {
		const destination = resolve(root, path);
		const relativePath = relative(root, destination);
		if (relativePath === "" || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
			throw new Error("evaluation_snapshot_path_outside_root");
		}
		await mkdir(dirname(destination), { recursive: true });
		await writeFile(destination, content, { encoding: "utf8", flag: "wx" });
	}
}

async function materializeRepositories(
	root: string,
	tasks: readonly AgentTaskBenchmarkSuite["cases"][number][],
	snapshots: readonly AgentTaskPinnedProjectSnapshot[],
): Promise<Map<string, ToolRouter>> {
	const sources = new Map(snapshots.map(({ projectId, snapshot }) => [snapshotKey(projectId, snapshot.revision), snapshot]));
	const repositories = new Map<string, ToolRouter>();
	for (const task of tasks) {
		const key = snapshotKey(task.projectId, task.revision);
		if (repositories.has(key)) continue;
		const snapshot = sources.get(key);
		if (snapshot === undefined) continue;
		const sourceRoot = resolve(root, `source-${repositories.size}`);
		await writeSnapshot(sourceRoot, snapshot);
		repositories.set(key, new ToolRouter(await realpath(sourceRoot)));
	}
	return repositories;
}

function snapshotKey(projectId: string, revision: string): string {
	return `${projectId.length}:${projectId}${revision.length}:${revision}`;
}

function sourceRevisionsFor(
	tasks: readonly AgentTaskBenchmarkSuite["cases"][number][],
	snapshots: readonly AgentTaskPinnedProjectSnapshot[],
): readonly { projectId: string; revision: string }[] {
	const revisions = new Map<string, { projectId: string; revision: string }>();
	for (const task of tasks) {
		const key = snapshotKey(task.projectId, task.revision);
		const snapshotExists = snapshots.some(({ projectId, snapshot }) =>
			projectId === task.projectId && snapshot.revision === task.revision);
		if (snapshotExists && !revisions.has(key)) revisions.set(key, { projectId: task.projectId, revision: task.revision });
	}
	return [...revisions.values()];
}
