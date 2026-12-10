// Runs Train or Validation for the real-model synthetic-user memory-quality phase.

import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkflow, type TurnInput } from "./workflow-manager.ts";
import type { TaskKind } from "./context-engine.ts";
import type { EvaluationModel } from "./pi-runtime.ts";
import {
	createPiSyntheticUserBenchmarkRuntime, SyntheticUserBenchmarkProcessError,
	type SyntheticUserBenchmarkRuntimeMetadata,
} from "./synthetic-user-benchmark-runtime.ts";
import {
	appendBenchmarkProcessDiagnostic, type BenchmarkProcessDiagnostics,
} from "./synthetic-user-process-diagnostics.ts";
import { detectToolHallucination, summarizeToolProtocol, type BenchmarkToolTelemetry, type ToolHallucination } from "./synthetic-user-tool-protocol.ts";
import { EvolutionEngine } from "./evolution-engine.ts";
import { MemoryCapture, type MemoryCaptureInput } from "./memory-capture.ts";
import { MemoryEngine } from "./memory-engine.ts";
import { routeMemoryRetrieval, type RetrievalRoute } from "./retrieval-router.ts";
import type { RetrievalTrace } from "./run-trace.ts";
import {
	applyBenchmarkProfileOnlyL1, PROFILE_ROUTING_ADAPTER, PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH, validateProfileRoutingAddendum,
	type ProfileRoutingAddendum, type ProfileRoutingAddendumScenario,
} from "./synthetic-user-profile-routing-addendum.ts";
import {
	createSyntheticUserTreatmentRecord, SYNTHETIC_USER_EXPERIMENT_GROUPS, type SyntheticUserRouterConfiguration,
	type SyntheticUserTreatmentRecord,
} from "./synthetic-user-experiment-protocol.ts";
import type { AgentRuntime } from "./session-manager.ts";
import { SessionManager } from "./session-manager.ts";
import { TrajectoryStore } from "./trajectory-store.ts";
import type { ModelUsage } from "./runtime-tools.ts";
import type { MemoryEntry } from "./long-term-memory.ts";
import { loadSyntheticUserSplit } from "./synthetic-user-suite-loader.ts";
import type {
	BenchmarkSplit, SyntheticGoldMemory, SyntheticUserPersona, SyntheticUserScenario, SyntheticUserSuite,
} from "./synthetic-user-benchmark-config.ts";
import { reviewMemoryClaim, type MemoryClaimSupportReview } from "./synthetic-user-claim-support.ts";

const PROVIDER = "xinqiaoai";
const MODEL = "qwen4";
const ENDPOINT = "https://xinqiaoai.xyz:15808/v1";
const EXPECTED_PI_VERSION = "1.6.0";
const PROMPT_VERSION = "memory-quality-v2.3.2";
const PROFILE_VERSION = "synthetic-user-profile-v2.3.2";
const CAPTURE_LIMIT = 3;

export type SyntheticUserPhase23Split = Exclude<BenchmarkSplit, "test">;
export type SyntheticUserPhase23Options = {
	split: SyntheticUserPhase23Split;
	suitePath: string;
	outputDirectory: string;
	piEntry: string;
};

export type SyntheticUserPhase23ModelCall = {
	stage: "memory_capture" | "claim_support_review" | "workflow";
	scenarioId: string;
	traceId?: string;
	message: string;
	systemContext: string;
	systemContextSha256: string;
	startedAt: string;
	elapsedMs: number;
	usage: readonly ModelUsage[];
	rawOutput: string;
	status: "completed" | "failed";
	error?: "model_call_failed";
	toolTelemetry?: BenchmarkToolTelemetry;
	toolHallucination?: ToolHallucination;
	processDiagnostics?: BenchmarkProcessDiagnostics;
};
export type SyntheticUserPhase23ModelMetadata = {
	provider: string;
	model: string;
	api: string;
	endpointHost: string;
	piRuntimeVersion: string;
	contextWindow: number;
	reasoning: boolean;
	temperature: string;
	seed: string;
	maxOutputTokens: string;
};
export type ModelCall = SyntheticUserPhase23ModelCall;
export type CaptureRecord = {
	traceId: string;
	sessionId: string;
	scenarioId: string;
	turnId: string;
	message: string;
	reply: string;
	modelOutput?: string;
	filteredOutput?: string;
	modelError?: string;
	claimReviews: MemoryClaimSupportReview[];
	storedCandidates: readonly {
		kind: string; title: string; content: string; quote: string; status: string; supportReview: "accepted" | "pending";
	}[];
	approvalStatus: "oracle_approved" | "pending_owner_review" | "none";
};
export type WorkflowRecord = {
	group: "M0" | "M1" | "M2" | "R0" | "R1";
	scenarioId: string;
	evaluationId: string;
	status: "completed" | "failed";
	reply: string;
	error?: string;
	actualRuntimeMessage?: string;
	actualRuntimeContext?: string;
	contextHash?: string;
	retrieval?: RetrievalTrace;
	memories: readonly {
		id: string; sourceMemoryId?: string; kind: string; title: string; content: string; version: number; projectId: string | null;
	}[];
	treatment?: SyntheticUserTreatmentRecord;
	modelCalls: readonly ModelCall[];
	toolProtocol: ReturnType<typeof summarizeToolProtocol>;
	elapsedMs: number;
};
export type ScenarioCapture = {
	scenario: SyntheticUserScenario;
	persona: SyntheticUserPersona;
	memory: MemoryEngine;
	records: CaptureRecord[];
	pendingContext?: string;
};
export type WorkflowEvaluation = { evaluationId: string; message: string; taskKind: TaskKind };
type WorkflowSubject = {
	scenarioId: string;
	personaId: string;
	projectId: string;
	evaluation: WorkflowEvaluation;
	memory: MemoryEngine;
	ownsMemory: boolean;
	pendingContext?: string;
	pendingContextSource?: "capture_pending_candidate" | "gold_transition_fixture";
	knownGoldMemories: readonly { memoryId: string; content: string }[];
	knownExtractedMemories: readonly { memoryId: string; content: string }[];
	fixtureMemoryIds: ReadonlyMap<string, string>;
	profileRoutingEligible: boolean;
	routerConfiguration: SyntheticUserRouterConfiguration | null;
};
export type UsageSummary = {
	providerUsageEventCount: number;
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
	costUsd: "unavailable_from_provider";
};

/** Executes the selected split, preserves raw model exchanges, and writes phase artifacts. */
export async function runSyntheticUserPhase23(options: SyntheticUserPhase23Options): Promise<{
	runId: string;
	scenarioCount: number;
	workflowRunCount: number;
	usage: UsageSummary;
	resultPath: string;
	reviewPath: string;
	processDiagnosticsPath: string;
}> {
	const modelMetadata = await confirmModelConfiguration(options.piEntry);
	const loaded = await loadSyntheticUserSplit(options.suitePath, options.split);
	if (loaded.kind === "invalid") throw new Error(`synthetic_user_suite_invalid:${loaded.issues.join(",")}`);
	const profileAddendum = options.split === "validation" ? await loadProfileRoutingAddendum() : undefined;
	const codeVersion = await codeVersionOf();
	const outputDirectory = resolve(options.outputDirectory);
	await mkdir(outputDirectory, { recursive: true });
	const resultPath = await nextResultPath(outputDirectory, options.split);
	const scenarios = loaded.suite.scenarios.filter(({ split, capabilityStatus }) =>
		split === options.split && capabilityStatus === "supported",
	);
	const runId = randomUUID();
	const processDiagnosticsFilename = `phase2.3-${options.split}-process-diagnostics.${runId}.jsonl`;
	const processDiagnosticsPath = join(outputDirectory, processDiagnosticsFilename);
	const calls: ModelCall[] = [];
	const model: EvaluationModel = { provider: modelMetadata.provider, model: modelMetadata.model };
	const runtimeMetadata: SyntheticUserBenchmarkRuntimeMetadata = {
		api: modelMetadata.api,
		endpointHost: modelMetadata.endpointHost,
		piRuntimeVersion: modelMetadata.piRuntimeVersion,
	};
	const runtime = createPiSyntheticUserBenchmarkRuntime(options.piEntry, process.cwd(), runtimeMetadata);
	const callModel = async (
		stage: ModelCall["stage"], scenarioId: string, traceId: string | undefined, message: string, systemContext: string,
	): Promise<string> => {
		const usage: ModelUsage[] = [];
		const startedAt = new Date().toISOString();
		const start = performance.now();
		let result: Awaited<ReturnType<typeof runtime>>;
		try {
			result = await runtime(model, message, systemContext, (event) => usage.push(event));
		} catch (error) {
			const processDiagnostics = error instanceof SyntheticUserBenchmarkProcessError
				? error.diagnostics
				: undefined;
			if (processDiagnostics !== undefined) {
				await appendBenchmarkProcessDiagnostic(processDiagnosticsPath, {
					runId, stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), status: "failed", diagnostics: processDiagnostics,
				});
			}
			calls.push({
				stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), message, systemContext,
				startedAt, elapsedMs: performance.now() - start, usage, rawOutput: "", status: "failed",
				error: "model_call_failed",
				...(processDiagnostics === undefined ? {} : { processDiagnostics }),
			});
			throw new Error(`synthetic_benchmark_model_call_failed; diagnostics=${processDiagnosticsFilename}`);
		}
		await appendBenchmarkProcessDiagnostic(processDiagnosticsPath, {
			runId, stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), status: "completed",
			diagnostics: result.processDiagnostics,
		});
		const rawOutput = result.reply;
		calls.push({
			stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), message, systemContext,
			systemContextSha256: createHash("sha256").update(systemContext, "utf8").digest("hex"),
			startedAt, elapsedMs: performance.now() - start, usage, rawOutput, status: "completed",
			toolTelemetry: result.toolTelemetry, toolHallucination: detectToolHallucination(rawOutput),
			processDiagnostics: result.processDiagnostics,
		});
		return rawOutput;
	};
	const captures: ScenarioCapture[] = [];
	const extractionReviews: Record<string, unknown>[] = [];
	for (const scenario of scenarios) {
		const persona = personaFor(loaded.suite, scenario.personaId);
		captures.push(await captureScenario(
			runId, scenario, persona, callModel, extractionReviews,
		));
	}
	const workflowRuns: WorkflowRecord[] = [];
	if (options.split === "train") {
		for (const captured of captures) {
			if (captured.scenario.scenarioId === "scenario-004") continue;
			for (const evaluation of captured.scenario.evaluationTasks) {
				for (const group of ["M0", "M1", "M2"] as const) {
					workflowRuns.push(await runWorkflow(
						group, captured, evaluation, callModel, calls, runId, modelMetadata,
					));
				}
			}
		}
	} else {
		for (const captured of captures) {
			if (captured.scenario.scenarioId === "scenario-004") continue;
			for (const evaluation of captured.scenario.evaluationTasks) {
				for (const group of ["M0", "M1", "M2"] as const) {
					workflowRuns.push(await runWorkflow(
						group, captured, evaluation, callModel, calls, runId, modelMetadata,
					));
				}
				if (profileMemoryIsRelevant(captured.scenario, evaluation)) {
					for (const group of ["R0", "R1"] as const) {
						workflowRuns.push(await runWorkflow(
							group, captured, evaluation, callModel, calls, runId, modelMetadata,
						));
					}
				}
			}
		}
	}
	if (profileAddendum !== undefined) {
		for (const scenario of profileAddendum.addendum.scenarios) {
			for (const group of ["R0", "R1"] as const) {
				workflowRuns.push(await runAddendumRoutingWorkflow(
					group, scenario, callModel, calls, runId, modelMetadata,
				));
			}
		}
	}
	const timestamp = new Date().toISOString();
	const metadata = {
		provider: PROVIDER, model: MODEL, api: "openai-completions", endpointHost: "xinqiaoai.xyz:15808",
		piRuntimeVersion: modelMetadata.piRuntimeVersion, contextWindow: modelMetadata.contextWindow,
		reasoning: modelMetadata.reasoning, temperature: modelMetadata.temperature, seed: modelMetadata.seed,
		maxOutputTokens: modelMetadata.maxOutputTokens, serverVersion: "unavailable", cost: "unavailable",
		processDiagnosticsPath,
		suiteId: loaded.suite.suiteId, suiteVersion: loaded.suite.version, suiteSha256: loaded.suiteSha256,
		split: options.split, scenarioIds: scenarios.map(({ scenarioId }) => scenarioId),
		addendumScenarioCount: profileAddendum?.addendum.scenarios.length ?? 0,
		promptVersion: PROMPT_VERSION, profileVersion: PROFILE_VERSION, candidateLimit: CAPTURE_LIMIT, codeVersion,
		runId, generatedAt: timestamp, dataBoundary: "synthetic_user_benchmark_only",
		profileRoutingAddendum: profileAddendum === undefined ? null : {
			file: "profile-routing-addendum.v1.json",
			sha256: profileAddendum.sha256,
			reviewStatus: profileAddendum.addendum.reviewStatus,
			scenarioIds: profileAddendum.addendum.scenarios.map(({ scenarioId }) => scenarioId),
		},
	};
	const usage = usageSummary(calls);
	const results = {
		phase: "synthetic-user-phase2.3-memory-quality", metadata,
		experimentProtocol: {
			version: "1.0.0",
			groups: SYNTHETIC_USER_EXPERIMENT_GROUPS,
			controls: [
				"同一 Scenario、当前请求和 Persona 使用同一 Run ID。",
				"各组使用相同 Provider、Model、Generation 参数、无工具权限和 Base Prompt 版本。",
				"每组拥有独立 Session；Memory Store 在实验组之间隔离。",
				"M0/M1/M2 使用相同生产 Router 与 Context 组装；处理变量是目标记忆内容。",
				"R0/R1 使用同一 Gold Profile Fixture；R1 只在默认 L0 时通过 Benchmark Adapter 改为 Profile-only L1。",
				"M1 的 Oracle 筛选标签不表示用户审批；M2/R0/R1 属于 Gold Fixture 上界或路由对照，不表示生产成绩。",
			],
		},
		counts: {
			scenarios: scenarios.length,
			addendumScenarios: profileAddendum?.addendum.scenarios.length ?? 0,
			captureTurns: captures.reduce((sum, { records }) => sum + records.length, 0),
			workflows: workflowRuns.length,
		},
		usage, captures: captures.map(({ scenario, persona, records, pendingContext }) => ({
			scenarioId: scenario.scenarioId, personaId: persona.personaId,
			records, pendingContext: pendingContext ?? null,
		})),
		workflowRuns, modelCalls: calls,
		toolProtocol: summarizeToolProtocol(calls),
		unrun: options.split === "validation"
			? [
				{ scope: "scenario-004", reason: "Gold 主题泄漏；从记忆因果主分析排除，诚实性单独审查" },
				{ scope: "scenario-049", reason: "source connector is not integrated; exploratory unsupported case" },
				{ scope: "test", reason: "Test Split is frozen and was not run" },
			]
			: [{ scope: "validation", reason: "Train iteration is not an evaluation result" }, { scope: "test", reason: "Test Split is frozen and was not run" }],
	};
	await writeFile(resultPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
	const reviewPath = join(outputDirectory, "phase2.3-extraction-review.v1.json");
	await appendExtractionReview(reviewPath, options.split, runId, extractionReviews);
	for (const captured of captures) captured.memory.close();
	return { runId, scenarioCount: scenarios.length, workflowRunCount: workflowRuns.length, usage, resultPath, reviewPath, processDiagnosticsPath };
}

export async function captureScenario(
	runId: string,
	scenario: SyntheticUserScenario,
	persona: SyntheticUserPersona,
	callModel: (stage: ModelCall["stage"], scenarioId: string, traceId: string | undefined, message: string, systemContext: string) => Promise<string>,
	extractionReviews: Record<string, unknown>[],
): Promise<ScenarioCapture> {
	const memory = new MemoryEngine(":memory:");
	const records: CaptureRecord[] = [];
	let activeRecord: CaptureRecord | undefined;
	const capture = new MemoryCapture(memory.extractionJobs, memory.rawMemories, memory.candidates, async (message, systemContext) => {
		if (activeRecord === undefined) throw new Error("synthetic_capture_record_missing");
		const traceId = activeRecord.traceId;
		const rawOutput = await callModel("memory_capture", scenario.scenarioId, traceId, message, systemContext);
		activeRecord.modelOutput = rawOutput;
		const sources = sourceTextsOf(message);
		const filtered = await supportReviewedOutput(
			rawOutput, sources,
			async (claim, quote) => reviewMemoryClaim(claim, quote, (reviewMessage, reviewContext) =>
				callModel("claim_support_review", scenario.scenarioId, traceId, reviewMessage, reviewContext)),
			activeRecord.claimReviews,
		);
		activeRecord.filteredOutput = filtered;
		extractionReviews.push({ scenarioId: scenario.scenarioId, traceId, rawModelOutput: rawOutput,
			filteredOutput: filtered, claimSupportReviews: activeRecord.claimReviews });
		return filtered;
	});
	for (const session of scenario.history) {
		let previousUser: { turnId: string; content: string } | undefined;
		for (const turn of session.turns) {
			if (turn.role === "user") {
				previousUser = turn;
				continue;
			}
			if (previousUser === undefined) continue;
			const traceId = `${runId}:${scenario.scenarioId}:${turn.turnId}:capture`;
			const record: CaptureRecord = {
				traceId, sessionId: session.sessionId, scenarioId: scenario.scenarioId, turnId: turn.turnId,
				message: previousUser.content, reply: turn.content, claimReviews: [], storedCandidates: [], approvalStatus: "none",
			};
			records.push(record);
			activeRecord = record;
			const input: MemoryCaptureInput = {
				traceId, projectId: persona.projectScope, taskKind: "conversation",
				message: previousUser.content, reply: turn.content, sources: [],
			};
			capture.enqueue(input);
			await capture.drain();
			activeRecord = undefined;
			const job = memory.extractionJobs.get(traceId);
			if (job?.status === "failed") record.modelError = job.error ?? "memory_extraction_failed";
			const stored = memory.candidates.pending().filter(({ traceId: candidateTrace }) => candidateTrace === traceId);
			const pendingSupportQuotes = new Set(record.claimReviews
				.filter(({ result }) => result.kind === "pending")
				.map(({ quote }) => quote));
			record.storedCandidates = stored.map(({ draft, evidence, status }) => ({
				kind: draft.kind, title: draft.title, content: draft.content, quote: evidence.quote, status,
				supportReview: pendingSupportQuotes.has(evidence.quote) ? "pending" : "accepted",
			}));
			const deferred = stored.some(({ draft, replacement }) =>
				draft.kind === "procedural" || (draft.kind === "profile" && replacement !== undefined),
			);
			for (const candidate of stored) {
				if (candidate.draft.kind === "procedural" || candidate.replacement !== undefined ||
					pendingSupportQuotes.has(candidate.evidence.quote)) continue;
				memory.candidates.decide(candidate.id, "approve", Date.now());
			}
			record.approvalStatus = stored.length === 0 ? "none"
				: deferred || pendingSupportQuotes.size > 0 ? "pending_owner_review" : "oracle_approved";
			previousUser = undefined;
		}
	}
	const pending = memory.candidates.pending().filter(({ draft }) => draft.projectId === persona.projectScope);
	const update = pending.find(({ draft, evidence }) => draft.kind === "profile" && evidence.supersedesQuote !== undefined);
	const procedure = pending.find(({ draft }) => draft.kind === "procedural");
	const pendingContext = update === undefined && procedure === undefined ? undefined : [
		"以下合成轨迹状态是待用户审批的候选，不是已生效记忆。不能把待审批偏好当成当前规则；可以说明状态并请求用户审核。",
		...(update === undefined ? [] : [`待审批偏好候选：${update.draft.content}`]),
		...(procedure === undefined ? [] : [`待审批程序候选：${procedure.draft.content}`]),
	].join("\n");
	return { scenario, persona, memory, records, ...(pendingContext === undefined ? {} : { pendingContext }) };
}

function profileMemoryIsRelevant(
	scenario: SyntheticUserScenario,
	evaluation: SyntheticUserScenario["evaluationTasks"][number],
): boolean {
	const profileIds = new Set(scenario.goldMemories
		.filter(({ kind, validity }) => kind === "profile" && validity.type === "persistent")
		.map(({ memoryId }) => memoryId));
	return scenario.capabilityStatus === "supported" && evaluation.retrievalMode !== "unsupported-source" &&
		evaluation.expectedMemoryIds.some((memoryId) => profileIds.has(memoryId));
}

async function supportReviewedOutput(
	rawOutput: string,
	sources: readonly string[],
	review: (claim: string, quote: string) => Promise<MemoryClaimSupportReview>,
	reviews: MemoryClaimSupportReview[],
): Promise<string> {
	const normalized = rawOutput.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
	const value: unknown = JSON.parse(normalized);
	if (!Array.isArray(value)) return "[]";
	const accepted: Record<string, unknown>[] = [];
	for (const item of value as unknown[]) {
		const candidate = recordOf(item);
		if (candidate === undefined || typeof candidate.content !== "string" || typeof candidate.quote !== "string" ||
			typeof candidate.sourceIndex !== "number" || !Number.isSafeInteger(candidate.sourceIndex)) continue;
		const source = sources[candidate.sourceIndex];
		if (source === undefined || !source.includes(candidate.quote)) continue;
		const result = await review(candidate.content, candidate.quote);
		reviews.push(result);
		if (result.result.kind === "rejected") continue;
		accepted.push({
			...candidate,
			content: result.result.claim,
			...(result.result.kind === "pending" ? { supportReviewPending: true } : {}),
		});
	}
	return JSON.stringify(accepted);
}

function sourceTextsOf(message: string): string[] {
	const input = recordOf(JSON.parse(message));
	const sources = input.sources as unknown[];
	return sources.map((item) => {
		const source = recordOf(item);
		return source.text as string;
	});
}

export async function runWorkflow(
	group: WorkflowRecord["group"],
	captured: ScenarioCapture,
	evaluation: SyntheticUserScenario["evaluationTasks"][number],
	callModel: (stage: ModelCall["stage"], scenarioId: string, traceId: string | undefined, message: string, systemContext: string) => Promise<string>,
	calls: readonly ModelCall[],
	runId: string,
	modelMetadata: Awaited<ReturnType<typeof confirmModelConfiguration>>,
): Promise<WorkflowRecord> {
	const memory = group === "M1" ? captured.memory : new MemoryEngine(":memory:");
	const fixtureMemoryIds = group === "M2" || group === "R0" || group === "R1"
		? seedBenchmarkMemories(memory, captured, group === "R0" || group === "R1")
		: new Map<string, string>();
	const pendingContext = group === "M0" ? undefined : group === "M1"
		? captured.pendingContext
		: goldPendingContext(captured.scenario);
	return runTreatmentWorkflow(group, {
		scenarioId: captured.scenario.scenarioId,
		personaId: captured.persona.personaId,
		projectId: captured.persona.projectScope,
		evaluation,
		memory,
		ownsMemory: group !== "M1",
		...(pendingContext === undefined ? {} : { pendingContext }),
		...(pendingContext === undefined ? {} : {
			pendingContextSource: group === "M1" ? "capture_pending_candidate" as const : "gold_transition_fixture" as const,
		}),
		knownGoldMemories: captured.scenario.goldMemories.map(({ memoryId, content }) => ({ memoryId, content })),
		knownExtractedMemories: captured.memory.longTerm.recent().map(({ id, content }) => ({ memoryId: id, content })),
		fixtureMemoryIds,
		profileRoutingEligible: profileMemoryIsRelevant(captured.scenario, evaluation),
		routerConfiguration: group === "R0" || group === "R1" ? {
			version: PROFILE_ROUTING_ADAPTER.version,
			configurationHash: PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH,
		} : null,
	}, callModel, calls, runId, modelMetadata);
}

async function runAddendumRoutingWorkflow(
	group: "R0" | "R1",
	scenario: ProfileRoutingAddendumScenario,
	callModel: (stage: ModelCall["stage"], scenarioId: string, traceId: string | undefined, message: string, systemContext: string) => Promise<string>,
	calls: readonly ModelCall[],
	runId: string,
	modelMetadata: Awaited<ReturnType<typeof confirmModelConfiguration>>,
): Promise<WorkflowRecord> {
	const memory = new MemoryEngine(":memory:");
	const profile = scenario.goldProfile;
	const fixture = memory.longTerm.add({
		kind: "profile", projectId: scenario.personaId, taskKind: "conversation", title: "用户表达偏好",
		content: profile.canonicalClaim, source: "合成历史 Profile Fixture", sourceType: "user",
		sourceRef: profile.evidenceRef, sourceQuote: profile.sourceQuote, sourceRevision: null,
	}, Date.now(), "Synthetic User Benchmark Gold Profile Fixture");
	return runTreatmentWorkflow(group, {
		scenarioId: scenario.scenarioId,
		personaId: scenario.personaId,
		projectId: scenario.personaId,
		evaluation: scenario.task,
		memory,
		ownsMemory: true,
		knownGoldMemories: [{ memoryId: profile.memoryId, content: profile.canonicalClaim }],
		knownExtractedMemories: [],
		fixtureMemoryIds: new Map([[fixture.id, profile.memoryId]]),
		profileRoutingEligible: scenario.eligibleForProfileRouting,
		routerConfiguration: {
			version: PROFILE_ROUTING_ADAPTER.version,
			configurationHash: PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH,
		},
	}, callModel, calls, runId, modelMetadata);
}

async function runTreatmentWorkflow(
	group: WorkflowRecord["group"],
	subject: WorkflowSubject,
	callModel: (stage: ModelCall["stage"], scenarioId: string, traceId: string | undefined, message: string, systemContext: string) => Promise<string>,
	calls: readonly ModelCall[],
	runId: string,
	modelMetadata: Awaited<ReturnType<typeof confirmModelConfiguration>>,
): Promise<WorkflowRecord> {
	const { evaluation, memory } = subject;
	const sessions = new SessionManager(":memory:", workflowRuntime(group, subject.scenarioId, evaluation, callModel, calls, subject.pendingContext));
	const trajectories = new TrajectoryStore(":memory:");
	const evolution = new EvolutionEngine(":memory:", trajectories);
	let routeObservation: { baseline: RetrievalRoute; effective: RetrievalRoute } | undefined;
	const profileRouter = (taskKind: Parameters<typeof routeMemoryRetrieval>[0], message: string, projectId?: string, depth?: "L2" | "L3") => {
		const baseline = routeMemoryRetrieval(taskKind, message, projectId, depth);
		const effective = applyBenchmarkProfileOnlyL1(
			baseline, group === "R1" && subject.profileRoutingEligible,
		);
		routeObservation = { baseline, effective };
		return effective;
	};
	const execute = createWorkflow(
		sessions, memory, trajectories, evolution,
		undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, profileRouter,
	);
	const sessionId = sessions.create();
	const turn: TurnInput = {
		message: evaluation.message, taskKind: evaluation.taskKind, sourcePaths: [], projectId: subject.projectId,
		caseId: `${runId}:${group}:${evaluation.evaluationId}`,
	};
	const started = performance.now();
	const beforeCalls = calls.length;
	const result = await execute(sessionId, turn);
	const elapsedMs = performance.now() - started;
	const trace = trajectories.get(result.traceId);
	const contextStep = trace?.run?.steps.find((step) => step.kind === "context");
	const retrieval = contextStep?.kind === "context" ? contextStep.retrieval : undefined;
	const retrievedMemoryIds = contextStep?.kind === "context" ? contextStep.memories.map(({ id }) => id) : [];
	const packet = contextStep?.kind === "context" ? contextStep.packet : undefined;
	const reply = result.kind === "completed" ? result.reply : "";
	const refs = trace?.memoryReferences ?? [];
	const activeMemories = refs.map(({ id, version }) => memory.longTerm.readVersion(id, version, Date.now()))
		.filter((entry) => entry !== undefined)
		.map(({ id, kind, title, content, version, projectId }) => ({
			id, ...(subject.fixtureMemoryIds.get(id) === undefined ? {} : { sourceMemoryId: subject.fixtureMemoryIds.get(id) }),
			kind, title, content, version, projectId,
		}));
	const modelCalls = calls.slice(beforeCalls);
	const actualCall = modelCalls.find(({ stage }) => stage === "workflow");
	const fallbackRoute = routeMemoryRetrieval(evaluation.taskKind, evaluation.message, subject.projectId);
	const routes = routeObservation ?? { baseline: fallbackRoute, effective: fallbackRoute };
	const treatment = createSyntheticUserTreatmentRecord({
		group,
		scenarioId: subject.scenarioId,
		personaId: subject.personaId,
		scopeId: subject.projectId ?? null,
		evaluationId: evaluation.evaluationId,
		request: evaluation.message,
		basePromptVersion: PROMPT_VERSION,
		model: {
			provider: PROVIDER, model: MODEL, api: "openai-completions", endpointHost: "xinqiaoai.xyz:15808",
			piRuntimeVersion: modelMetadata.piRuntimeVersion, contextWindow: modelMetadata.contextWindow,
			reasoning: modelMetadata.reasoning, temperature: modelMetadata.temperature,
			seed: modelMetadata.seed, maxOutputTokens: modelMetadata.maxOutputTokens,
		},
		toolPermissions: actualCall?.toolTelemetry ?? null,
		baselineRoute: routes.baseline,
		effectiveRoute: routes.effective,
		routerConfiguration: subject.routerConfiguration,
		routerObserved: routeObservation !== undefined,
		retrievedMemoryIds,
		injectedMemories: activeMemories,
		...(subject.pendingContext === undefined ? {} : {
			supplementalMemoryContext: {
				source: subject.pendingContextSource ?? "gold_transition_fixture",
				content: subject.pendingContext,
			},
		}),
		knownGoldMemories: subject.knownGoldMemories,
		knownExtractedMemories: subject.knownExtractedMemories,
		finalContext: actualCall?.systemContext ?? "",
		...(packet === undefined ? {} : { contextPacket: packet }),
	});
	const record: WorkflowRecord = {
		group, scenarioId: subject.scenarioId, evaluationId: evaluation.evaluationId,
		status: result.kind === "completed" ? "completed" : "failed", reply,
		...(result.kind === "completed" ? {} : { error: result.kind }),
		...(actualCall === undefined ? {} : {
			actualRuntimeMessage: actualCall.message, actualRuntimeContext: actualCall.systemContext,
		}),
		...(packet === undefined ? {} : { contextHash: packet.contextHash }),
		...(retrieval === undefined ? {} : { retrieval }),
		memories: activeMemories, treatment, modelCalls, elapsedMs,
		toolProtocol: summarizeToolProtocol(modelCalls),
	};
	sessions.close();
	evolution.close();
	trajectories.close();
	if (subject.ownsMemory) memory.close();
	return record;
}

function workflowRuntime(
	group: WorkflowRecord["group"],
	scenarioId: string,
	evaluation: WorkflowEvaluation,
	callModel: (stage: ModelCall["stage"], scenarioId: string, traceId: string | undefined, message: string, systemContext: string) => Promise<string>,
	calls: readonly ModelCall[],
	pendingContext: string | undefined,
): AgentRuntime {
	return async (_sessionId, message, systemContext, _tools, onUsage) => {
		const context = [systemContext, pendingContext].filter((part) => part !== undefined).join("\n");
		const result = await callModel("workflow", scenarioId, `${group}:${evaluation.evaluationId}`, message, context);
		const latest = calls.at(-1);
		for (const usage of latest?.usage ?? []) onUsage?.(usage);
		return result;
	};
}

function seedBenchmarkMemories(memory: MemoryEngine, captured: ScenarioCapture, profileOnly: boolean): Map<string, string> {
	const { scenario, persona } = captured;
	const memories = scenario.goldMemories.filter(({ kind, validity }) =>
		validity.type === "persistent" && (!profileOnly || kind === "profile"),
	);
	const fixtureMemoryIds = new Map<string, string>();
	for (const gold of memories) fixtureMemoryIds.set(addGoldFixture(memory, persona, scenario, gold).id, gold.memoryId);
	return fixtureMemoryIds;
}

function goldPendingContext(scenario: SyntheticUserScenario): string | undefined {
	if (!scenario.memoryTransitions?.some(({ reviewRequired }) => reviewRequired)) return undefined;
	return "合成历史状态：存在待用户审核的 Profile 更新。更新获批前，不得宣称新偏好已生效；可以说明当前需要用户审核。";
}

function addGoldFixture(
	memory: MemoryEngine, persona: SyntheticUserPersona, scenario: SyntheticUserScenario, gold: SyntheticGoldMemory,
	): MemoryEntry {
	const sourceType = gold.kind === "procedural" ? "trajectory" : gold.sourceKind;
	const sourceQuote = gold.supportingRuns?.map(({ quote }) => quote).join("\n") ?? gold.sourceQuote;
	return memory.longTerm.add({
		kind: gold.kind, projectId: persona.projectScope, taskKind: "conversation", title: gold.title,
		content: gold.content, source: `合成历史 fixture：${scenario.scenarioId}`,
		sourceType, sourceRef: `synthetic:${scenario.scenarioId}`, sourceQuote, sourceRevision: null,
	}, Date.now(), "合成用户 Benchmark fixture");
}

export async function confirmModelConfiguration(piEntry: string): Promise<{
	provider: string; model: string; api: string; endpointHost: string;
	piRuntimeVersion: string; contextWindow: number; reasoning: boolean;
	temperature: string; seed: string; maxOutputTokens: string;
}> {
	const profilePath = join(homedir(), ".pi", "agent", "models.json");
	const profile: unknown = JSON.parse(await readFile(profilePath, "utf8"));
	const root = recordOf(profile);
	if (root === undefined) throw new Error("qwen_provider_configuration_invalid");
	const providers = recordOf(root.providers);
	if (providers === undefined) throw new Error("qwen_provider_configuration_invalid");
	const provider = recordOf(providers[PROVIDER]);
	if (provider === undefined || !Array.isArray(provider.models)) throw new Error("qwen_provider_configuration_invalid");
	const models = provider.models;
	const configuredModel = models.map(recordOf).find((candidate) => candidate?.id === MODEL);
	if (provider.baseUrl !== ENDPOINT || provider.api !== "openai-completions" || configuredModel === undefined ||
		configuredModel.contextWindow !== 128000 || configuredModel.reasoning !== true) {
		throw new Error("qwen_endpoint_or_model_configuration_changed");
	}
	const piRuntimeVersion = execFileSync(process.execPath, [resolve(piEntry), "--version"], {
		cwd: process.cwd(), encoding: "utf8", timeout: 10_000, windowsHide: true,
	}).trim();
	if (piRuntimeVersion !== EXPECTED_PI_VERSION) throw new Error("pi_runtime_version_changed");
	return {
		provider: PROVIDER, model: MODEL, api: "openai-completions", endpointHost: "xinqiaoai.xyz:15808",
		piRuntimeVersion, contextWindow: configuredModel.contextWindow, reasoning: configuredModel.reasoning,
		temperature: configuredModel.temperature === undefined ? "not_configured" : String(configuredModel.temperature),
		seed: configuredModel.seed === undefined ? "not_configured" : String(configuredModel.seed),
		maxOutputTokens: configuredModel.maxTokens === undefined ? "not_configured" : String(configuredModel.maxTokens),
	};
}

function personaFor(suite: SyntheticUserSuite, personaId: string): SyntheticUserPersona {
	const persona = suite.personas.find(({ personaId: id }) => id === personaId);
	if (persona === undefined) throw new Error(`synthetic_persona_missing:${personaId}`);
	return persona;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: undefined;
}

export function usageSummary(calls: readonly ModelCall[]): UsageSummary {
	const usage = calls.flatMap(({ usage: events }) => events);
	return {
		providerUsageEventCount: usage.length,
		inputTokens: usage.reduce((total, event) => total + (event.inputTokens ?? 0), 0),
		outputTokens: usage.reduce((total, event) => total + (event.outputTokens ?? 0), 0),
		totalTokens: usage.reduce((total, event) => total + event.tokens, 0),
		costUsd: "unavailable_from_provider",
	};
}

async function codeVersionOf(): Promise<Record<string, string>> {
	const files = [
		"context-engine.ts",
		"context-packet.ts",
		"long-term-memory.ts",
		"memory-candidate-store.ts",
		"memory-capture.ts",
		"memory-engine.ts",
		"retrieval-router.ts",
		"synthetic-user-benchmark-config.ts",
		"synthetic-user-benchmark-runtime.ts",
		"synthetic-user-benchmark-telemetry.mjs",
		"synthetic-user-claim-support.ts",
		"synthetic-user-experiment-protocol.ts",
		"synthetic-user-phase23-runner.ts",
		"synthetic-user-profile-routing-addendum.ts",
		"synthetic-user-suite-loader.ts",
		"synthetic-user-tool-protocol.ts",
		"workflow-manager.ts",
	];
	const sourceDirectory = dirname(fileURLToPath(import.meta.url));
	const hashes: Record<string, string> = {};
	for (const file of files) {
		hashes[`apps/personal-agent/src/${file}`] = createHash("sha256").update(await readFile(join(sourceDirectory, file))).digest("hex");
	}
	return hashes;
}

async function loadProfileRoutingAddendum(): Promise<{ addendum: ProfileRoutingAddendum; sha256: string }> {
	const path = new URL("../benchmarks/synthetic-user/profile-routing-addendum.v1.json", import.meta.url);
	const source = await readFile(path, "utf8");
	const validation = validateProfileRoutingAddendum(JSON.parse(source) as unknown);
	if (validation.kind === "invalid") throw new Error(`profile_routing_addendum_invalid:${validation.issues.join(",")}`);
	return { addendum: validation.addendum, sha256: createHash("sha256").update(source, "utf8").digest("hex") };
}

async function nextResultPath(outputDirectory: string, split: SyntheticUserPhase23Split): Promise<string> {
	for (let version = 1;; version++) {
		const path = join(outputDirectory, `phase2.3-${split}-results.v${version}.json`);
		try {
			const file = await open(path, "wx");
			await file.close();
			return path;
		} catch (error) {
			if (recordOf(error)?.code !== "EEXIST") throw error;
		}
	}
}

async function appendExtractionReview(
	path: string,
	split: SyntheticUserPhase23Split,
	runId: string,
	runs: readonly Record<string, unknown>[],
): Promise<void> {
	let report: { phase: string; trainRuns: readonly unknown[]; validationRuns: readonly unknown[] } = {
		phase: "synthetic-user-phase2.3-extraction-review", trainRuns: [], validationRuns: [],
	};
	try {
		report = JSON.parse(await readFile(path, "utf8")) as typeof report;
	} catch (error) {
		if (recordOf(error)?.code !== "ENOENT") throw error;
	}
	const updated = split === "train"
		? { ...report, trainRunId: runId, trainRuns: [...report.trainRuns, ...runs] }
		: { ...report, validationRunId: runId, validationRuns: [...report.validationRuns, ...runs] };
	await writeFile(path, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
}
