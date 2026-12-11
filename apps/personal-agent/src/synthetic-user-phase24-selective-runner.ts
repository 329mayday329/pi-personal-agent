// Executes only compatible Train jobs and persists every request boundary for safe resumption.

import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, open, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import type { MemoryDraft, MemoryEntry } from "./long-term-memory.ts";
import { memoryDraftOf } from "./long-term-memory.ts";
import { MemoryEngine } from "./memory-engine.ts";
import type { MemoryClaimSupportReview } from "./synthetic-user-claim-support.ts";
import { reviewMemoryClaim } from "./synthetic-user-claim-support.ts";
import {
	BENCHMARK_BASE_PROMPT_SHA256, BENCHMARK_BASE_PROMPT_VERSION, runWorkflow,
	type ModelCall, type ScenarioCapture, type SyntheticUserPhase23ModelMetadata, type WorkflowRecord,
} from "./synthetic-user-phase23-runner.ts";
import {
	PHASE24_CALL_BUDGET, PHASE24_CAPTURE_LIMIT, PHASE24_CAPTURE_SYSTEM_CONTEXT, PHASE24_SOURCE_RUN_ID, captureRequestOf, hashModelConfiguration,
	loadPhase24SelectivePlan, type Phase24CaptureDecision, type Phase24HistoricalCaptureRecord,
	type Phase24HistoricalCaptureScenario, type Phase24HistoricalModelCall, type Phase24ModelConfiguration,
	type Phase24ScenarioReusePlan, type Phase24SelectiveReusePlan, type Phase24Stage,
} from "./synthetic-user-phase24-selective-plan.ts";
import { createPiSyntheticUserBenchmarkRuntime, SyntheticUserBenchmarkProcessError, type SyntheticUserBenchmarkRuntimeResult } from "./synthetic-user-benchmark-runtime.ts";
import { appendBenchmarkProcessDiagnostic, type BenchmarkProcessDiagnostics } from "./synthetic-user-process-diagnostics.ts";
import type { ModelUsage } from "./runtime-tools.ts";
import type { SyntheticUserPersona, SyntheticUserScenario, SyntheticUserSuite } from "./synthetic-user-benchmark-config.ts";

export type Phase24BudgetStage = Phase24Stage;
export type Phase24RuntimeRequest = {
	jobId: string;
	stage: Phase24BudgetStage;
	scenarioId: string;
	traceId: string;
	message: string;
	systemContext: string;
};
export type Phase24RuntimeResponse = {
	reply: string;
	usage: readonly ModelUsage[];
	processDiagnostics?: BenchmarkProcessDiagnostics;
	toolTelemetry?: SyntheticUserBenchmarkRuntimeResult["toolTelemetry"];
};
export type Phase24Runtime = (request: Phase24RuntimeRequest) => Promise<Phase24RuntimeResponse>;
export type Phase24CaptureCandidate = {
	candidateId: string;
	index: number;
	draft: MemoryDraft;
	quote: string;
	sourceLabel: string;
	supersedesQuote?: string;
	status: "pending_review" | "invalid_candidate" | "ineligible_must_not_store" | "rejected" | "pending" | "benchmark_oracle_approved";
	review?: MemoryClaimSupportReview;
	approvalAuthority?: "benchmark_only_oracle";
	rawApprovalLabel?: string | null;
	memory?: MemoryDraft;
};
export type Phase24CaptureResult = {
	scenarioId: string;
	turnId: string;
	traceId: string;
	status: "completed" | "failed" | "invalid_capture_output" | "candidate_limit_exceeded" | "blocked_call_budget_exhausted";
	input: string;
	rawOutput?: string;
	filteredOutput?: string;
	error?: string;
	candidates: readonly Phase24CaptureCandidate[];
	modelCallId?: string;
};
export type Phase24WorkflowArtifact = WorkflowRecord & {
	approvalAuthority?: "benchmark_only_oracle";
	approvalLabel?: "benchmark_oracle_approved" | "none";
	rawApprovalLabel?: string | null;
};
export type Phase24SelectiveRunResult = {
	status: "completed" | "blocked";
	runId: string;
	sourceRunId: string;
	trainDatasetSha256: string;
	callBudget: ReturnType<Phase24CallBudget["snapshot"]>;
	captures: readonly Phase24CaptureResult[];
	claimReviews: readonly Phase24CaptureCandidate[];
	workflows: readonly Phase24WorkflowArtifact[];
	blockedJobs: readonly { jobId: string; reason: string }[];
	modelCalls: readonly ModelCall[];
	artifacts: Readonly<Record<string, string>>;
};
export type Phase24ExecuteOptions = {
	plan: Phase24SelectiveReusePlan;
	suite: SyntheticUserSuite;
	historyCaptures: ReadonlyMap<string, Phase24HistoricalCaptureScenario>;
	historyModelCalls: readonly Phase24HistoricalModelCall[];
	outputDirectory: string;
	runtime: Phase24Runtime;
	modelConfiguration: Phase24ModelConfiguration;
	selectedStages?: readonly Phase24Stage[];
	selectedScenarioIds?: readonly string[];
	resumeCheckpointPath?: string;
};

type Phase24CheckpointEvent =
	| { kind: "run_started"; runId: string; sourceRunId: string; datasetSha256: string; modelConfigurationHash: string; selectionHash: string; createdAt: string }
	| { kind: "job_pending"; jobId: string; stage: Phase24BudgetStage; scenarioId: string; traceId?: string; at: string }
	| { kind: "call_started"; jobId: string; stage: Phase24BudgetStage; scenarioId: string; traceId: string; inputHash: string; promptHash: string; modelConfigurationHash: string; codeHash: string; budgetConsumed: true; at: string }
	| { kind: "call_completed"; jobId: string; stage: Phase24BudgetStage; scenarioId: string; traceId: string; inputHash: string; promptHash: string; modelConfigurationHash: string; codeHash: string; budgetConsumed: true; call: ModelCall; at: string }
	| { kind: "call_failed"; jobId: string; stage: Phase24BudgetStage; scenarioId: string; traceId: string; inputHash: string; promptHash: string; modelConfigurationHash: string; codeHash: string; budgetConsumed: true; call: ModelCall; at: string }
	| { kind: "capture_completed"; jobId: string; result: Phase24CaptureResult; at: string }
	| { kind: "candidate_review_completed"; jobId: string; candidate: Phase24CaptureCandidate; at: string }
	| { kind: "workflow_completed"; jobId: string; workflow: Phase24WorkflowArtifact; at: string }
	| { kind: "job_blocked"; jobId: string; stage: Phase24BudgetStage; scenarioId: string; reason: string; at: string };
type CheckpointCallState =
	| { kind: "missing" }
	| { kind: "running"; event: Extract<Phase24CheckpointEvent, { kind: "call_started" }> }
	| { kind: "completed"; event: Extract<Phase24CheckpointEvent, { kind: "call_completed" }> }
	| { kind: "failed"; event: Extract<Phase24CheckpointEvent, { kind: "call_failed" }> };
type CheckpointLoad = {
	runId: string;
	events: Phase24CheckpointEvent[];
	checkpointPath: string;
	eventPath: string;
	diagnosticsPath: string;
};
const STAGE_LIMITS: Readonly<Record<Phase24BudgetStage, number>> = {
	capture: PHASE24_CALL_BUDGET.memory_capture,
	"claim-review": PHASE24_CALL_BUDGET.claim_support_review,
	"workflow-m0": PHASE24_CALL_BUDGET.workflow_m0,
	"workflow-m1": PHASE24_CALL_BUDGET.workflow_m1,
	"workflow-m2": PHASE24_CALL_BUDGET.workflow_m2,
};
const benchmarkApprovalReason = "Synthetic User Benchmark Oracle Approval";
const outputSuffixes = ["capture-results", "review-results", "workflow-results", "manifest"] as const;
const CHECKPOINT_CODE_FILES: Readonly<Record<Phase24BudgetStage, readonly string[]>> = {
	capture: ["apps/personal-agent/src/synthetic-user-phase23-runner.ts", "apps/personal-agent/src/synthetic-user-benchmark-runtime.ts",
		"apps/personal-agent/src/memory-capture.ts", "apps/personal-agent/src/memory-engine.ts",
		"apps/personal-agent/src/memory-candidate-store.ts", "apps/personal-agent/src/long-term-memory.ts",
		"apps/personal-agent/src/synthetic-user-claim-support.ts", "apps/personal-agent/src/synthetic-user-suite-loader.ts"],
	"claim-review": ["apps/personal-agent/src/synthetic-user-phase23-runner.ts", "apps/personal-agent/src/synthetic-user-benchmark-runtime.ts",
		"apps/personal-agent/src/synthetic-user-claim-support.ts", "apps/personal-agent/src/memory-capture.ts"],
	"workflow-m0": ["apps/personal-agent/src/synthetic-user-phase23-runner.ts", "apps/personal-agent/src/synthetic-user-benchmark-runtime.ts",
		"apps/personal-agent/src/synthetic-user-experiment-protocol.ts", "apps/personal-agent/src/memory-engine.ts",
		"apps/personal-agent/src/memory-candidate-store.ts", "apps/personal-agent/src/long-term-memory.ts",
		"apps/personal-agent/src/workflow-manager.ts", "apps/personal-agent/src/context-engine.ts",
		"apps/personal-agent/src/context-packet.ts", "apps/personal-agent/src/retrieval-router.ts",
		"apps/personal-agent/src/synthetic-user-suite-loader.ts"],
	"workflow-m1": ["apps/personal-agent/src/synthetic-user-phase23-runner.ts", "apps/personal-agent/src/synthetic-user-benchmark-runtime.ts",
		"apps/personal-agent/src/synthetic-user-experiment-protocol.ts", "apps/personal-agent/src/memory-engine.ts",
		"apps/personal-agent/src/memory-candidate-store.ts", "apps/personal-agent/src/long-term-memory.ts",
		"apps/personal-agent/src/workflow-manager.ts", "apps/personal-agent/src/context-engine.ts",
		"apps/personal-agent/src/context-packet.ts", "apps/personal-agent/src/retrieval-router.ts",
		"apps/personal-agent/src/synthetic-user-suite-loader.ts"],
	"workflow-m2": ["apps/personal-agent/src/synthetic-user-phase23-runner.ts", "apps/personal-agent/src/synthetic-user-benchmark-runtime.ts",
		"apps/personal-agent/src/synthetic-user-experiment-protocol.ts", "apps/personal-agent/src/memory-engine.ts",
		"apps/personal-agent/src/memory-candidate-store.ts", "apps/personal-agent/src/long-term-memory.ts",
		"apps/personal-agent/src/workflow-manager.ts", "apps/personal-agent/src/context-engine.ts",
		"apps/personal-agent/src/context-packet.ts", "apps/personal-agent/src/retrieval-router.ts",
		"apps/personal-agent/src/synthetic-user-suite-loader.ts"],
};

/** Enforces the total and per-stage model-call limits at the provider-call boundary. */
export class Phase24CallBudget {
	readonly #consumed = new Map<Phase24BudgetStage, number>();
	readonly #reservedCallIds = new Set<string>();
	#total = 0;

	constructor(startedCalls: readonly { jobId: string; stage: Phase24BudgetStage }[] = []) {
		for (const call of startedCalls) {
			if (this.#reservedCallIds.has(call.jobId)) continue;
			this.#reservedCallIds.add(call.jobId);
			this.#consumed.set(call.stage, (this.#consumed.get(call.stage) ?? 0) + 1);
			this.#total++;
		}
	}

	reserve(stage: Phase24BudgetStage, jobId: string): void {
		if (this.#reservedCallIds.has(jobId)) throw new Error("phase24_duplicate_call_reservation");
		const consumed = this.#consumed.get(stage) ?? 0;
		if (consumed >= STAGE_LIMITS[stage] || this.#total >= PHASE24_CALL_BUDGET.total) {
			throw new Error("blocked_call_budget_exhausted");
		}
		this.#reservedCallIds.add(jobId);
		this.#consumed.set(stage, consumed + 1);
		this.#total++;
	}

	snapshot(): { total: number; byStage: Readonly<Record<Phase24BudgetStage, number>>; hardLimit: number } {
		return {
			total: this.#total,
			byStage: {
				capture: this.#consumed.get("capture") ?? 0,
				"claim-review": this.#consumed.get("claim-review") ?? 0,
				"workflow-m0": this.#consumed.get("workflow-m0") ?? 0,
				"workflow-m1": this.#consumed.get("workflow-m1") ?? 0,
				"workflow-m2": this.#consumed.get("workflow-m2") ?? 0,
			},
			hardLimit: PHASE24_CALL_BUDGET.total,
		};
	}
}

/** Creates a model runtime for an explicitly approved real execution; Dry Run never calls this factory. */
export function createPhase24RealRuntime(
	piEntry: string,
	modelConfiguration: Phase24ModelConfiguration,
): Phase24Runtime {
	const runtime = createPiSyntheticUserBenchmarkRuntime(piEntry, process.cwd(), {
		api: modelConfiguration.api,
		endpointHost: modelConfiguration.endpointHost,
		piRuntimeVersion: modelConfiguration.piRuntimeVersion,
	});
	return async (request) => {
		const usage: ModelUsage[] = [];
		const result = await runtime(
			{ provider: modelConfiguration.provider, model: modelConfiguration.model },
			request.message,
			request.systemContext,
			(event) => usage.push(event),
		);
		return { reply: result.reply, usage, processDiagnostics: result.processDiagnostics, toolTelemetry: result.toolTelemetry };
	};
}

/** Executes only selected rerun jobs and never repeats a failed or interrupted model request. */
export async function executePhase24SelectiveRun(options: Phase24ExecuteOptions): Promise<Phase24SelectiveRunResult> {
	const selectedStages = new Set(options.selectedStages ?? ["capture", "claim-review", "workflow-m0", "workflow-m1", "workflow-m2"]);
	const selectedScenarioIds = options.selectedScenarioIds === undefined ? undefined : new Set(options.selectedScenarioIds);
	const selectedRows = options.plan.scenarios.filter(({ scenarioId }) => selectedScenarioIds === undefined || selectedScenarioIds.has(scenarioId));
	if (selectedScenarioIds !== undefined && selectedRows.length !== selectedScenarioIds.size) throw new Error("phase24_selected_scenario_unknown");
	const selectedBudget = selectedCallEstimate(selectedRows, selectedStages);
	if (selectedBudget.total > PHASE24_CALL_BUDGET.total || !stageBudgetsFit(selectedBudget)) {
		throw new Error(`phase24_selected_call_budget_exceeded:${selectedBudget.total}`);
	}
	const checkpoint = await openCheckpoint(options, selectedStages, selectedRows);
	const callStates = callStatesOf(checkpoint.events);
	const startedCalls = [...callStates.entries()].flatMap(([jobId, state]) =>
		state.kind === "missing" ? [] : [{ jobId, stage: state.event.stage }],
	);
	const budget = new Phase24CallBudget(startedCalls);
	const callsByJobId = new Map<string, ModelCall>();
	for (const [jobId, state] of callStates) if (state.kind === "completed" || state.kind === "failed") callsByJobId.set(jobId, state.event.call);
	const blockedJobs: { jobId: string; reason: string }[] = [];
	const blockedJobIds = new Set<string>();
	const addBlockedJob = (jobId: string, reason: string): void => {
		if (blockedJobIds.has(jobId)) return;
		blockedJobIds.add(jobId);
		blockedJobs.push({ jobId, reason });
	};
	const captureResults = new Map<string, Phase24CaptureResult>();
	const reviewResults = new Map<string, Phase24CaptureCandidate>();
	const workflowResults = new Map<string, Phase24WorkflowArtifact>();
	const pendingJobIds = new Set<string>();
	for (const event of checkpoint.events) {
		switch (event.kind) {
			case "job_pending": pendingJobIds.add(event.jobId); break;
			case "capture_completed": captureResults.set(event.jobId, event.result); break;
			case "candidate_review_completed": reviewResults.set(event.jobId, event.candidate); break;
			case "workflow_completed": workflowResults.set(event.jobId, event.workflow); break;
			case "job_blocked": addBlockedJob(event.jobId, event.reason); break;
			default: break;
		}
	}
	for (const [jobId, result] of captureResults) {
		if (result.status !== "completed" && !blockedJobs.some((blocked) => blocked.jobId === jobId)) {
			addBlockedJob(jobId, result.error ?? result.status);
		}
	}
	const append = async (event: Phase24CheckpointEvent): Promise<void> => {
		await appendFile(checkpoint.checkpointPath, `${JSON.stringify(event)}\n`, "utf8");
		checkpoint.events.push(event);
	};
	const ensurePending = async (jobId: string, stage: Phase24BudgetStage, scenarioId: string, traceId?: string): Promise<void> => {
		if (pendingJobIds.has(jobId)) return;
		const event: Phase24CheckpointEvent = {
			kind: "job_pending", jobId, stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), at: new Date().toISOString(),
		};
		await append(event);
		pendingJobIds.add(jobId);
	};
	const invoke = async (
		stage: Phase24BudgetStage,
		jobId: string,
		scenarioId: string,
		traceId: string,
		message: string,
		systemContext: string,
	): Promise<ModelCall> => {
		const inputHash = sha256(message);
		const promptHash = sha256(systemContext);
		const modelConfigurationHash = hashModelConfiguration(options.modelConfiguration);
		const codeHash = codeHashForStage(stage, options.plan.currentCodeHashes);
		const prior = callStates.get(jobId) ?? { kind: "missing" as const };
		if (prior.kind === "completed") {
			assertCheckpointHashes(prior.event, inputHash, promptHash, modelConfigurationHash, codeHash);
			return prior.event.call;
		}
		if (prior.kind === "failed") throw new Error(`phase24_failed_call_requires_explicit_retry:${jobId}`);
		if (prior.kind === "running") throw new Error(`phase24_interrupted_unknown:${jobId}`);
		budget.reserve(stage, jobId);
		const started: Extract<Phase24CheckpointEvent, { kind: "call_started" }> = {
			kind: "call_started", jobId, stage, scenarioId, traceId, inputHash, promptHash,
			modelConfigurationHash, codeHash, budgetConsumed: true, at: new Date().toISOString(),
		};
		await append(started);
		callStates.set(jobId, { kind: "running", event: started });
		const start = performance.now();
		const startedAt = new Date().toISOString();
		let response: Phase24RuntimeResponse;
		try {
			response = await options.runtime({ jobId, stage, scenarioId, traceId, message, systemContext });
		} catch (error) {
			const diagnostics = error instanceof SyntheticUserBenchmarkProcessError ? error.diagnostics : undefined;
			const call: ModelCall = {
				stage: stage === "capture" ? "memory_capture" : stage === "claim-review" ? "claim_support_review" : "workflow",
				scenarioId, traceId, message, systemContext, systemContextSha256: promptHash,
				startedAt, elapsedMs: performance.now() - start, usage: [], rawOutput: "", status: "failed", error: "model_call_failed",
				...(diagnostics === undefined ? {} : { processDiagnostics: diagnostics }),
			};
			const failed: Extract<Phase24CheckpointEvent, { kind: "call_failed" }> = {
				kind: "call_failed", jobId, stage, scenarioId, traceId, inputHash, promptHash,
				modelConfigurationHash, codeHash, budgetConsumed: true, call, at: new Date().toISOString(),
			};
			await append(failed);
			callStates.set(jobId, { kind: "failed", event: failed });
			callsByJobId.set(jobId, call);
			await appendFile(checkpoint.eventPath, `${JSON.stringify({ kind: "model_call_failed", runId: checkpoint.runId, call })}\n`, "utf8");
			if (diagnostics !== undefined) {
				await appendBenchmarkProcessDiagnostic(checkpoint.diagnosticsPath, {
					runId: checkpoint.runId, stage: call.stage, scenarioId, traceId, status: "failed", diagnostics,
				});
			}
			throw new Error(`phase24_model_call_failed:${jobId}`);
		}
		const call: ModelCall = {
			stage: stage === "capture" ? "memory_capture" : stage === "claim-review" ? "claim_support_review" : "workflow",
			scenarioId, traceId, message, systemContext, systemContextSha256: promptHash,
			startedAt, elapsedMs: performance.now() - start, usage: response.usage,
			rawOutput: response.reply, status: "completed",
			...(response.toolTelemetry === undefined ? {} : { toolTelemetry: response.toolTelemetry }),
			...(response.processDiagnostics === undefined ? {} : { processDiagnostics: response.processDiagnostics }),
		};
		const completed: Extract<Phase24CheckpointEvent, { kind: "call_completed" }> = {
			kind: "call_completed", jobId, stage, scenarioId, traceId, inputHash, promptHash,
			modelConfigurationHash, codeHash, budgetConsumed: true, call, at: new Date().toISOString(),
		};
		await append(completed);
		callStates.set(jobId, { kind: "completed", event: completed });
		callsByJobId.set(jobId, call);
		await appendFile(checkpoint.eventPath, `${JSON.stringify({ kind: "model_call_completed", runId: checkpoint.runId, call })}\n`, "utf8");
		if (response.processDiagnostics !== undefined) await appendBenchmarkProcessDiagnostic(checkpoint.diagnosticsPath, {
			runId: checkpoint.runId, stage: call.stage, scenarioId, traceId, status: "completed", diagnostics: response.processDiagnostics,
		});
		return call;
	};
	const getCapture = async (row: Phase24ScenarioReusePlan, decision: Phase24CaptureDecision, scenario: SyntheticUserScenario,
		persona: SyntheticUserPersona): Promise<Phase24CaptureResult | undefined> => {
		if (decision.decision.kind !== "rerun" || !selectedStages.has("capture")) return undefined;
		const jobId = `capture:${row.scenarioId}:${decision.turnId}`;
		const existing = captureResults.get(jobId);
		if (existing !== undefined) return existing;
		const request = captureRequestOf(scenario, decision.turnId, checkpoint.runId);
		await ensurePending(`${jobId}:call`, "capture", row.scenarioId, request.traceId);
		let call: ModelCall;
		try {
			call = await invoke("capture", `${jobId}:call`, row.scenarioId, request.traceId, request.message, PHASE24_CAPTURE_SYSTEM_CONTEXT);
		} catch (error) {
			const reason = errorMessage(error);
			const result: Phase24CaptureResult = {
				scenarioId: row.scenarioId, turnId: decision.turnId, traceId: request.traceId,
				status: reason === "blocked_call_budget_exhausted" ? "blocked_call_budget_exhausted" : "failed",
				input: request.message, error: reason, candidates: [],
			};
			await append({ kind: "capture_completed", jobId, result, at: new Date().toISOString() });
			await append({ kind: "job_blocked", jobId, stage: "capture", scenarioId: row.scenarioId, reason: result.error ?? result.status, at: new Date().toISOString() });
			captureResults.set(jobId, result);
			addBlockedJob(jobId, reason);
			return result;
		}
		const output = candidateArray(call.rawOutput);
		if (output.kind === "invalid") {
			const result: Phase24CaptureResult = {
				scenarioId: row.scenarioId, turnId: decision.turnId, traceId: request.traceId,
				status: "invalid_capture_output", input: request.message, rawOutput: call.rawOutput,
				error: "capture_output_not_json_array", candidates: [], modelCallId: `${jobId}:call`,
			};
			await append({ kind: "capture_completed", jobId, result, at: new Date().toISOString() });
			await append({ kind: "job_blocked", jobId, stage: "capture", scenarioId: row.scenarioId, reason: result.error ?? result.status, at: new Date().toISOString() });
			captureResults.set(jobId, result);
			addBlockedJob(jobId, result.error ?? result.status);
			return result;
		}
		if (output.items.length > PHASE24_CAPTURE_LIMIT) {
			const result: Phase24CaptureResult = {
				scenarioId: row.scenarioId, turnId: decision.turnId, traceId: request.traceId,
				status: "candidate_limit_exceeded", input: request.message, rawOutput: call.rawOutput,
				error: "candidate_limit_exceeded", candidates: [], modelCallId: `${jobId}:call`,
			};
			await append({ kind: "capture_completed", jobId, result, at: new Date().toISOString() });
			await append({ kind: "job_blocked", jobId, stage: "capture", scenarioId: row.scenarioId, reason: result.error ?? result.status, at: new Date().toISOString() });
			captureResults.set(jobId, result);
			addBlockedJob(jobId, result.error ?? result.status);
			return result;
		}
		const candidates = output.items.map((item, index) => candidateDraftOf(
			item, index, row.scenarioId, request.traceId, persona.projectScope, request.message, scenario,
		));
		const result: Phase24CaptureResult = {
			scenarioId: row.scenarioId, turnId: decision.turnId, traceId: request.traceId,
			status: "completed", input: request.message, rawOutput: call.rawOutput,
			filteredOutput: JSON.stringify(candidates.filter(({ status }) => status !== "invalid_candidate").map(({ draft, quote, index }) => ({
				kind: draft.kind, title: draft.title, content: draft.content, quote, index,
			}))),
			candidates, modelCallId: `${jobId}:call`,
		};
		await append({ kind: "capture_completed", jobId, result, at: new Date().toISOString() });
		captureResults.set(jobId, result);
		return result;
	};
	for (const row of selectedRows) {
		if (row.capabilityStatus !== "supported") continue;
		const scenario = scenarioOf(options.suite, row.scenarioId);
		const persona = personaOf(options.suite, row.personaId);
		for (const decision of row.capture) await getCapture(row, decision, scenario, persona);
	}
	const candidateTasks = new Map<string, { row: Phase24ScenarioReusePlan; scenario: SyntheticUserScenario; persona: SyntheticUserPersona; result: Phase24CaptureResult; candidate: Phase24CaptureCandidate }>();
	for (const row of selectedRows) {
		if (row.capabilityStatus !== "supported" || !selectedStages.has("claim-review")) continue;
		const scenario = scenarioOf(options.suite, row.scenarioId);
		const persona = personaOf(options.suite, row.personaId);
		for (const decision of row.capture) {
			if (decision.decision.kind !== "rerun") continue;
			const result = captureResults.get(`capture:${row.scenarioId}:${decision.turnId}`);
			if (result?.status !== "completed") continue;
			for (const candidate of result.candidates) {
				if (candidate.status !== "pending_review") continue;
				candidateTasks.set(candidate.candidateId, { row, scenario, persona, result, candidate });
			}
		}
	}
	for (const [candidateId, task] of candidateTasks) {
		const jobId = `review:${candidateId}`;
		const completed = reviewResults.get(jobId);
		if (completed !== undefined) continue;
		await ensurePending(jobId, "claim-review", task.row.scenarioId, task.result.traceId);
		let reviewCallIndex = 0;
		try {
			const review = await reviewMemoryClaim(task.candidate.draft.content, task.candidate.quote, async (message, systemContext) => {
				const stepId = `${jobId}:step-${reviewCallIndex++}`;
				const call = await invoke("claim-review", stepId, task.row.scenarioId, task.result.traceId, message, systemContext);
				return call.rawOutput;
			});
			const accepted = review.result.kind === "accepted";
			const draft = accepted && task.candidate.draft.kind !== "procedural"
				? { ...task.candidate.draft, content: review.result.claim, source: `轨迹 ${task.result.traceId} · ${task.candidate.sourceLabel}`,
					sourceRef: `${task.result.traceId}:${task.candidate.sourceLabel}`, sourceQuote: task.candidate.quote }
				: undefined;
			const canApprove = draft !== undefined && !candidateSupersedes(task.candidate);
			const candidate: Phase24CaptureCandidate = {
				...task.candidate,
				status: canApprove ? "benchmark_oracle_approved" : accepted ? "pending" : review.result.kind === "rejected" ? "rejected" : "pending",
				review,
				...(canApprove ? { approvalAuthority: "benchmark_only_oracle" as const, rawApprovalLabel: null, memory: draft } : {}),
			};
			await append({ kind: "candidate_review_completed", jobId, candidate, at: new Date().toISOString() });
			reviewResults.set(jobId, candidate);
		} catch (error) {
			const reason = errorMessage(error);
			addBlockedJob(jobId, reason);
			const candidate: Phase24CaptureCandidate = {
				...task.candidate,
				status: "pending",
				rawApprovalLabel: null,
			};
			await append({ kind: "candidate_review_completed", jobId, candidate, at: new Date().toISOString() });
			await append({ kind: "job_blocked", jobId, stage: "claim-review", scenarioId: task.row.scenarioId, reason, at: new Date().toISOString() });
			reviewResults.set(jobId, candidate);
		}
	}
	for (const row of selectedRows) {
		if (row.capabilityStatus !== "supported") continue;
		for (const workflow of row.workflows) {
			for (const group of ["M0", "M1", "M2"] as const) {
				const decision = workflow[group];
				const stage = `workflow-${group.toLowerCase()}` as const;
				if (decision.kind !== "rerun" || !selectedStages.has(stage)) continue;
				const jobId = `${stage}:${row.scenarioId}:${workflow.evaluationId}`;
				if (workflowResults.has(jobId)) continue;
				await ensurePending(jobId, stage, row.scenarioId);
				const scenario = scenarioOf(options.suite, row.scenarioId);
				const persona = personaOf(options.suite, row.personaId);
				const memory = group === "M1"
					? captureMemoryOf(row, captureResults, reviewResults, options.historyCaptures)
					: new MemoryEngine(":memory:");
				if (group === "M1" && hasUnusableFreshCapture(row, captureResults)) {
					const reason = "blocked_pending_candidate";
					addBlockedJob(jobId, reason);
					await append({ kind: "job_blocked", jobId, stage, scenarioId: row.scenarioId, reason, at: new Date().toISOString() });
					memory.close();
					continue;
				}
				const evaluation = scenario.evaluationTasks.find(({ evaluationId }) => evaluationId === workflow.evaluationId);
				if (evaluation === undefined) throw new Error(`phase24_evaluation_missing:${row.scenarioId}:${workflow.evaluationId}`);
				const captured: ScenarioCapture = { scenario, persona, memory, records: [] };
				const runCalls: ModelCall[] = [];
				const callModel = async (_callStage: ModelCall["stage"], scenarioId: string, traceId: string | undefined,
					message: string, systemContext: string): Promise<string> => {
					const call = await invoke(stage, `${jobId}:call`, scenarioId, traceId ?? jobId, message, systemContext);
					runCalls.push(call);
					return call.rawOutput;
				};
				try {
					const record = await runWorkflow(group, captured, evaluation, callModel, runCalls, checkpoint.runId, modelMetadata(options.modelConfiguration));
					if (group === "M0") assertM0MemoryIsolation(record, scenario, [...captureResults.values()].filter(({ scenarioId }) => scenarioId === row.scenarioId));
					const treatment = record.treatment;
					if (treatment === undefined) throw new Error("phase24_workflow_treatment_missing");
					const rawApprovalLabel = treatment.approvalLabel;
					const artifact: Phase24WorkflowArtifact = {
						...record,
						...(group === "M1" ? {
							approvalAuthority: "benchmark_only_oracle" as const,
							approvalLabel: treatment.injectedMemoryIds.length === 0 ? "none" as const : "benchmark_oracle_approved" as const,
							rawApprovalLabel,
						} : {}),
					};
					await append({ kind: "workflow_completed", jobId, workflow: artifact, at: new Date().toISOString() });
					workflowResults.set(jobId, artifact);
				} catch (error) {
					const reason = errorMessage(error);
					addBlockedJob(jobId, reason);
					await append({ kind: "job_blocked", jobId, stage, scenarioId: row.scenarioId, reason, at: new Date().toISOString() });
				} finally {
					memory.close();
				}
			}
		}
	}
	const captures = [...captureResults.values()].filter(({ scenarioId }) => selectedScenarioIds === undefined || selectedScenarioIds.has(scenarioId));
	const claimReviews = [...reviewResults.values()].filter(({ candidateId }) => selectedScenarioIds === undefined ||
		[...selectedScenarioIds].some((scenarioId) => candidateId.startsWith(`${scenarioId}:`)));
	const workflows = [...workflowResults.values()].filter(({ scenarioId }) => selectedScenarioIds === undefined || selectedScenarioIds.has(scenarioId));
	const modelCalls = [...callsByJobId.values()];
	const artifacts = await writeRunArtifacts(checkpoint, options.plan, budget.snapshot(), captures, claimReviews, workflows, modelCalls, blockedJobs);
	return {
		status: blockedJobs.length === 0 ? "completed" : "blocked",
		runId: checkpoint.runId,
		sourceRunId: options.plan.sourceRunId,
		trainDatasetSha256: options.plan.train.sha256,
		callBudget: budget.snapshot(),
		captures,
		claimReviews,
		workflows,
		blockedJobs,
		modelCalls,
		artifacts,
	};
}

/** Serializes the selected work without creating a run ID, session, checkpoint, or model call. */
export function phase24DryRun(plan: Phase24SelectiveReusePlan, options: {
	selectedStages?: readonly Phase24Stage[];
	selectedScenarioIds?: readonly string[];
} = {}): {
	status: "ready" | "blocked";
	trainDatasetSha256: string;
	selectedScenarioIds: readonly string[];
	readFiles: readonly string[];
	notReadFiles: readonly string[];
	selectedCalls: { capture: number; claimReviewMaximum: number; M0: number; M1: number; M2: number; totalMaximum: number };
	budgetFits: boolean;
	modelRequests: 0;
	unsupportedScenarioIds: readonly string[];
	decisions: readonly Phase24ScenarioReusePlan[];
} {
	const stages = new Set(options.selectedStages ?? ["capture", "claim-review", "workflow-m0", "workflow-m1", "workflow-m2"]);
	const ids = options.selectedScenarioIds === undefined ? undefined : new Set(options.selectedScenarioIds);
	const scenarios = plan.scenarios.filter(({ scenarioId }) => ids === undefined || ids.has(scenarioId));
	const budget = selectedCallEstimate(scenarios, stages);
	const fits = stageBudgetsFit(budget) && budget.total <= PHASE24_CALL_BUDGET.total;
	return {
		status: plan.status === "ready_for_fake_runtime_and_dry_run" && fits ? "ready" : "blocked",
		trainDatasetSha256: plan.train.sha256,
		selectedScenarioIds: scenarios.map(({ scenarioId }) => scenarioId),
		readFiles: plan.filesRead,
		notReadFiles: plan.filesNotRead,
		selectedCalls: {
			capture: budget.capture,
			claimReviewMaximum: budget["claim-review"],
			M0: budget["workflow-m0"], M1: budget["workflow-m1"], M2: budget["workflow-m2"],
			totalMaximum: budget.total,
		},
		budgetFits: fits,
		modelRequests: 0,
		unsupportedScenarioIds: plan.train.unsupportedScenarioIds,
		decisions: scenarios,
	};
}

type SelectedCallEstimate = Record<Phase24BudgetStage, number> & { total: number };

function selectedCallEstimate(rows: readonly Phase24ScenarioReusePlan[], stages: ReadonlySet<Phase24Stage>): SelectedCallEstimate {
	const counts: Record<Phase24BudgetStage, number> = {
		capture: 0, "claim-review": 0, "workflow-m0": 0, "workflow-m1": 0, "workflow-m2": 0,
	};
	for (const row of rows) {
		if (row.capabilityStatus !== "supported") continue;
		if (stages.has("capture")) counts.capture += row.capture.filter(({ decision }) => decision.kind === "rerun").length;
		if (stages.has("claim-review")) {
			const possibleCandidates = row.capture.filter(({ decision }) => decision.kind === "rerun").length * PHASE24_CAPTURE_LIMIT;
			counts["claim-review"] += Math.min(PHASE24_CALL_BUDGET.claim_support_review, possibleCandidates * 2);
		}
		for (const [group, stage] of [["M0", "workflow-m0"], ["M1", "workflow-m1"], ["M2", "workflow-m2"]] as const) {
			if (!stages.has(stage)) continue;
			counts[stage] += row.workflows.flatMap((workflow) => workflow[group].kind === "rerun" ? [workflow[group]] : []).length;
		}
	}
	counts["claim-review"] = Math.min(PHASE24_CALL_BUDGET.claim_support_review, counts["claim-review"]);
	return { ...counts, total: Object.values(counts).reduce((total, count) => total + count, 0) };
}

function stageBudgetsFit(counts: SelectedCallEstimate): boolean {
	return counts.capture <= PHASE24_CALL_BUDGET.memory_capture && counts["claim-review"] <= PHASE24_CALL_BUDGET.claim_support_review &&
		counts["workflow-m0"] <= PHASE24_CALL_BUDGET.workflow_m0 && counts["workflow-m1"] <= PHASE24_CALL_BUDGET.workflow_m1 &&
		counts["workflow-m2"] <= PHASE24_CALL_BUDGET.workflow_m2;
}

async function openCheckpoint(
	options: Phase24ExecuteOptions,
	selectedStages: ReadonlySet<Phase24Stage>,
	selectedRows: readonly Phase24ScenarioReusePlan[],
): Promise<CheckpointLoad> {
	const outputDirectory = resolve(options.outputDirectory);
	await mkdir(outputDirectory, { recursive: true });
	if (options.resumeCheckpointPath !== undefined) {
		const checkpointPath = resolve(options.resumeCheckpointPath);
		const events = (await readFile(checkpointPath, "utf8")).trim().split(/\r?\n/).map((line) => checkpointEventOf(JSON.parse(line) as unknown));
		const started = events.find((event): event is Extract<Phase24CheckpointEvent, { kind: "run_started" }> => event.kind === "run_started");
		if (started === undefined || started.datasetSha256 !== options.plan.train.sha256 ||
			started.modelConfigurationHash !== hashModelConfiguration(options.modelConfiguration) || started.sourceRunId !== options.plan.sourceRunId ||
			started.selectionHash !== selectionHash(selectedStages, selectedRows)) {
			throw new Error("phase24_checkpoint_fingerprint_mismatch");
		}
		const runId = started.runId;
		return {
			runId, events, checkpointPath,
			eventPath: join(outputDirectory, `phase2.4.1-train-events.${runId}.jsonl`),
			diagnosticsPath: join(outputDirectory, `phase2.4.1-train-process-diagnostics.${runId}.jsonl`),
		};
	}
	const runId = randomUUID();
	const checkpointPath = join(outputDirectory, `phase2.4.1-train-checkpoints.${runId}.jsonl`);
	const eventPath = join(outputDirectory, `phase2.4.1-train-events.${runId}.jsonl`);
	const diagnosticsPath = join(outputDirectory, `phase2.4.1-train-process-diagnostics.${runId}.jsonl`);
	const handles = await Promise.all([open(checkpointPath, "wx"), open(eventPath, "wx"), open(diagnosticsPath, "wx")]);
	await Promise.all(handles.map((handle) => handle.close()));
	const events: Phase24CheckpointEvent[] = [];
	const createdAt = new Date().toISOString();
	const started: Extract<Phase24CheckpointEvent, { kind: "run_started" }> = {
		kind: "run_started", runId, sourceRunId: options.plan.sourceRunId, datasetSha256: options.plan.train.sha256,
		modelConfigurationHash: hashModelConfiguration(options.modelConfiguration), selectionHash: selectionHash(selectedStages, selectedRows),
		createdAt,
	};
	const pending: Extract<Phase24CheckpointEvent, { kind: "job_pending" }>[] = [];
	for (const row of selectedRows) {
		if (row.capabilityStatus !== "supported") continue;
		if (selectedStages.has("capture")) for (const capture of row.capture) {
			if (capture.decision.kind === "rerun") pending.push({
				kind: "job_pending", jobId: `capture:${row.scenarioId}:${capture.turnId}:call`, stage: "capture",
				scenarioId: row.scenarioId, traceId: capture.traceId, at: createdAt,
			});
		}
		for (const workflow of row.workflows) for (const group of ["M0", "M1", "M2"] as const) {
			const stage = `workflow-${group.toLowerCase()}` as const;
			if (selectedStages.has(stage) && workflow[group].kind === "rerun") pending.push({
				kind: "job_pending", jobId: `${stage}:${row.scenarioId}:${workflow.evaluationId}`, stage,
				scenarioId: row.scenarioId, at: createdAt,
			});
		}
	}
	await appendFile(checkpointPath, `${[started, ...pending].map((event) => JSON.stringify(event)).join("\n")}\n`, "utf8");
	events.push(started);
	events.push(...pending);
	return { runId, events, checkpointPath, eventPath, diagnosticsPath };
}

function selectionHash(stages: ReadonlySet<Phase24Stage>, scenarios: readonly Phase24ScenarioReusePlan[]): string {
	const parts = [...stages].sort();
	for (const row of scenarios) {
		parts.push(row.scenarioId, row.capabilityStatus);
		if (stages.has("capture")) for (const capture of row.capture) {
			if (capture.decision.kind === "rerun") parts.push(`capture:${capture.turnId}`);
		}
		if (stages.has("claim-review")) for (const capture of row.capture) {
			if (capture.decision.kind === "rerun") parts.push(`claim-review:${capture.turnId}`);
		}
		for (const workflow of row.workflows) {
			for (const group of ["M0", "M1", "M2"] as const) {
				const stage = `workflow-${group.toLowerCase()}` as Phase24Stage;
				if (stages.has(stage) && workflow[group].kind === "rerun") parts.push(`${stage}:${workflow.evaluationId}`);
			}
		}
	}
	return hashParts(parts);
}

function callStatesOf(events: readonly Phase24CheckpointEvent[]): Map<string, CheckpointCallState> {
	const states = new Map<string, CheckpointCallState>();
	for (const event of events) {
		switch (event.kind) {
			case "call_started": states.set(event.jobId, { kind: "running", event }); break;
			case "call_completed": states.set(event.jobId, { kind: "completed", event }); break;
			case "call_failed": states.set(event.jobId, { kind: "failed", event }); break;
			default: break;
		}
	}
	return states;
}

function assertCheckpointHashes(
	event: Extract<Phase24CheckpointEvent, { kind: "call_completed" }>,
	inputHash: string,
	promptHash: string,
	modelConfigurationHash: string,
	codeHash: string,
): void {
	if (event.inputHash !== inputHash || event.promptHash !== promptHash || event.modelConfigurationHash !== modelConfigurationHash || event.codeHash !== codeHash) {
		throw new Error(`phase24_checkpoint_call_fingerprint_mismatch:${event.jobId}`);
	}
}

function codeHashForStage(stage: Phase24BudgetStage, currentHashes: Readonly<Record<string, string>>): string {
	const parts = CHECKPOINT_CODE_FILES[stage].flatMap((path) => {
		const hash = currentHashes[path];
		if (hash === undefined) throw new Error(`phase24_checkpoint_code_hash_missing:${path}`);
		return [path, hash];
	});
	return hashParts(parts);
}

function candidateArray(rawOutput: string): { kind: "valid"; items: unknown[] } | { kind: "invalid" } {
	let source = rawOutput.trim();
	const lines = source.split(/\r?\n/);
	const fence = String.fromCharCode(96).repeat(3);
	if (lines.length >= 2 && lines[0]?.startsWith(fence) && lines.at(-1) === fence) source = lines.slice(1, -1).join("\n").trim();
	let value: unknown;
	try {
		value = JSON.parse(source);
	} catch {
		return { kind: "invalid" };
	}
	return Array.isArray(value) ? { kind: "valid", items: value } : { kind: "invalid" };
}

function candidateDraftOf(
	value: unknown,
	index: number,
	scenarioId: string,
	traceId: string,
	projectId: string,
	requestMessage: string,
	scenario: SyntheticUserScenario,
): Phase24CaptureCandidate {
	const row = recordOf(value);
	if (row === undefined || typeof row.sourceIndex !== "number" || !Number.isSafeInteger(row.sourceIndex) ||
		typeof row.quote !== "string" || typeof row.content !== "string") {
		return invalidCandidate(scenarioId, traceId, index);
	}
	const input = recordOf(parseJson(requestMessage));
	const sources = input?.sources;
	if (!Array.isArray(sources) || row.sourceIndex < 0 || row.sourceIndex >= sources.length) return invalidCandidate(scenarioId, traceId, index);
	const source = recordOf(sources[row.sourceIndex]);
	if (source === undefined || typeof source.text !== "string" || typeof source.label !== "string" ||
		typeof source.kind !== "string") return invalidCandidate(scenarioId, traceId, index);
	const quote = row.quote.trim();
	if (quote.length < 4 || quote.length > 240 || !source.text.includes(quote)) return invalidCandidate(scenarioId, traceId, index);
	const supersedesQuote = row.supersedesQuote;
	if (supersedesQuote !== undefined && (typeof supersedesQuote !== "string" || supersedesQuote.trim() === "")) {
			return invalidCandidate(scenarioId, traceId, index);
		}
		if (supersedesQuote !== undefined && !source.text.includes(supersedesQuote.trim())) {
		return invalidCandidate(scenarioId, traceId, index);
	}
	const draft = memoryDraftOf({ ...row, projectId, taskKind: "conversation", source: "" });
	if (draft === undefined) return invalidCandidate(scenarioId, traceId, index);
	const expectedSource = draft.kind === "profile" ? "user" : draft.kind === "semantic" ? "source" : "answer";
	if (source.kind !== expectedSource) return invalidCandidate(scenarioId, traceId, index);
	if (scenario.mustNotStore.some(({ content, sourceQuote }) => content === draft.content || sourceQuote === quote)) {
		return {
			candidateId: `${scenarioId}:${traceId}:${index}`, index, draft: { ...draft, sourceQuote: quote }, quote,
			sourceLabel: source.label, status: "ineligible_must_not_store", rawApprovalLabel: null,
		};
	}
	return {
		candidateId: `${scenarioId}:${traceId}:${index}`,
		index,
		draft: { ...draft, sourceQuote: quote },
		quote,
		sourceLabel: source.label,
		...(typeof supersedesQuote === "string" ? { supersedesQuote: supersedesQuote.trim() } : {}),
		status: "pending_review",
		rawApprovalLabel: null,
	};
}

function invalidCandidate(scenarioId: string, traceId: string, index: number): Phase24CaptureCandidate {
	return {
		candidateId: `${scenarioId}:${traceId}:${index}`,
		index,
		draft: {
			kind: "episodic", projectId: null, taskKind: "conversation", title: "invalid_candidate", content: "invalid_candidate",
			source: "", sourceType: "answer", sourceRef: null, sourceQuote: "", sourceRevision: null,
		},
		quote: "",
		sourceLabel: "",
		status: "invalid_candidate",
		rawApprovalLabel: null,
	};
}

function candidateSupersedes(candidate: Phase24CaptureCandidate): boolean {
	return candidate.supersedesQuote !== undefined;
}

function captureMemoryOf(
	row: Phase24ScenarioReusePlan,
	captures: ReadonlyMap<string, Phase24CaptureResult>,
	reviews: ReadonlyMap<string, Phase24CaptureCandidate>,
	history: ReadonlyMap<string, Phase24HistoricalCaptureScenario>,
): MemoryEngine {
	const memory = new MemoryEngine(":memory:");
	const historical = history.get(row.scenarioId);
	const rerunTraceIds = new Set(row.capture.filter(({ decision }) => decision.kind === "rerun").map(({ traceId }) => traceId));
	for (const memoryValue of historical?.longTermMemories ?? []) {
		const sourceRef = memoryValue.sourceRef;
		if (typeof sourceRef === "string" && [...rerunTraceIds].some((traceId) => sourceRef.startsWith(`${traceId}:`))) continue;
		const draft = memoryDraftOf(memoryValue);
		if (draft !== undefined) memory.longTerm.add(draft, typeof memoryValue.updatedAt === "number" ? memoryValue.updatedAt : Date.now(), benchmarkApprovalReason);
	}
	for (const result of captures.values()) {
		if (result.scenarioId !== row.scenarioId) continue;
		for (const candidate of result.candidates) {
			const review = reviews.get(`review:${candidate.candidateId}`);
			if (review?.memory !== undefined) memory.longTerm.add(review.memory, Date.now(), benchmarkApprovalReason);
		}
	}
	return memory;
}

function hasUnusableFreshCapture(row: Phase24ScenarioReusePlan, captures: ReadonlyMap<string, Phase24CaptureResult>): boolean {
	return row.capture.some(({ turnId, decision }) => decision.kind === "rerun" &&
		captures.get(`capture:${row.scenarioId}:${turnId}`)?.status !== "completed");
}

function assertM0MemoryIsolation(
	record: WorkflowRecord,
	scenario: SyntheticUserScenario,
	captures: readonly Phase24CaptureResult[],
): void {
	const treatment = record.treatment;
	if (treatment === undefined || treatment.injectedMemoryIds.length > 0 || treatment.promptAudit.goldMemoryIdsVisible.length > 0 ||
		treatment.promptAudit.extractedMemoryIdsVisible.length > 0) throw new Error("phase24_m0_memory_leak_detected");
	const context = record.actualRuntimeContext ?? "";
	for (const memory of scenario.goldMemories) {
		if (memory.validity.type === "persistent" && context.includes(memory.content)) throw new Error("phase24_m0_gold_memory_context_leak_detected");
	}
	for (const candidate of captures.flatMap(({ candidates }) => candidates)) {
		if (candidate.status !== "invalid_candidate" && context.includes(candidate.draft.content)) {
			throw new Error("phase24_m0_capture_memory_context_leak_detected");
		}
	}
}

function scenarioOf(suite: SyntheticUserSuite, scenarioId: string): SyntheticUserScenario {
	const scenario = suite.scenarios.find(({ scenarioId: id }) => id === scenarioId);
	if (scenario === undefined) throw new Error(`phase24_scenario_missing:${scenarioId}`);
	return scenario;
}

function personaOf(suite: SyntheticUserSuite, personaId: string): SyntheticUserPersona {
	const persona = suite.personas.find(({ personaId: id }) => id === personaId);
	if (persona === undefined) throw new Error(`phase24_persona_missing:${personaId}`);
	return persona;
}

function modelMetadata(configuration: Phase24ModelConfiguration): SyntheticUserPhase23ModelMetadata {
	return { ...configuration };
}

async function writeRunArtifacts(
	checkpoint: CheckpointLoad,
	plan: Phase24SelectiveReusePlan,
	callBudget: ReturnType<Phase24CallBudget["snapshot"]>,
	captures: readonly Phase24CaptureResult[],
	claimReviews: readonly Phase24CaptureCandidate[],
	workflows: readonly Phase24WorkflowArtifact[],
	modelCalls: readonly ModelCall[],
	blockedJobs: readonly { jobId: string; reason: string }[],
): Promise<Record<string, string>> {
	const artifacts: Record<string, string> = {
		checkpoint: checkpoint.checkpointPath,
		events: checkpoint.eventPath,
		processDiagnostics: checkpoint.diagnosticsPath,
	};
	const values: Record<(typeof outputSuffixes)[number], unknown> = {
		"capture-results": { runId: checkpoint.runId, trainDatasetSha256: plan.train.sha256, captures },
		"review-results": { runId: checkpoint.runId, trainDatasetSha256: plan.train.sha256, claimReviews },
		"workflow-results": { runId: checkpoint.runId, trainDatasetSha256: plan.train.sha256, workflows },
		manifest: {
			schemaVersion: 1, runId: checkpoint.runId, sourceRunId: plan.sourceRunId, status: blockedJobs.length === 0 ? "completed" : "blocked",
			trainDatasetSha256: plan.train.sha256, modelConfigurationHash: plan.modelConfigurationHash,
			callBudget, judgeCallCount: 0, modelCalls: modelCalls.length,
			usage: usageOf(modelCalls), costUsd: "unavailable_from_provider", blockedJobs,
			rubricStatus: "pending_human_review", finalScoresAllowed: false,
		},
	};
	for (const suffix of outputSuffixes) {
		for (let version = 1; ; version++) {
			const path = join(dirname(checkpoint.checkpointPath), `phase2.4.1-train-${suffix}.${checkpoint.runId}.v${version}.json`);
			let file: Awaited<ReturnType<typeof open>>;
			try {
				file = await open(path, "wx");
			} catch (error) {
				if (error instanceof Error && "code" in error && error.code === "EEXIST") continue;
				throw error;
			}
			await file.writeFile(`${JSON.stringify(values[suffix], null, 2)}\n`, "utf8");
			await file.close();
			artifacts[suffix] = path;
			break;
		}
	}
	return artifacts;
}

function usageOf(calls: readonly ModelCall[]): { inputTokens: number; outputTokens: number; totalTokens: number; usageEvents: number } {
	const usage = calls.flatMap(({ usage: events }) => events);
	return {
		inputTokens: usage.reduce((sum, event) => sum + (event.inputTokens ?? 0), 0),
		outputTokens: usage.reduce((sum, event) => sum + (event.outputTokens ?? 0), 0),
		totalTokens: usage.reduce((sum, event) => sum + event.tokens, 0),
		usageEvents: usage.length,
	};
}

function checkpointEventOf(value: unknown): Phase24CheckpointEvent {
	const row = recordOf(value);
	if (row === undefined || typeof row.kind !== "string") throw new Error("phase24_checkpoint_event_invalid");
	switch (row.kind) {
		case "run_started":
			if (typeof row.runId !== "string" || typeof row.sourceRunId !== "string" || typeof row.datasetSha256 !== "string" ||
				typeof row.modelConfigurationHash !== "string" || typeof row.selectionHash !== "string" || typeof row.createdAt !== "string") throw new Error("phase24_checkpoint_start_invalid");
			return row as unknown as Extract<Phase24CheckpointEvent, { kind: "run_started" }>;
		case "job_pending":
			if (typeof row.jobId !== "string" || typeof row.stage !== "string" || typeof row.scenarioId !== "string" ||
				typeof row.at !== "string" || (row.traceId !== undefined && typeof row.traceId !== "string")) throw new Error("phase24_checkpoint_pending_invalid");
			if (row.stage !== "capture" && row.stage !== "claim-review" && row.stage !== "workflow-m0" &&
				row.stage !== "workflow-m1" && row.stage !== "workflow-m2") throw new Error("phase24_checkpoint_stage_invalid");
			return row as unknown as Extract<Phase24CheckpointEvent, { kind: "job_pending" }>;
		case "call_started":
		case "call_completed":
		case "call_failed":
			if (typeof row.jobId !== "string" || typeof row.stage !== "string" || typeof row.scenarioId !== "string" ||
				typeof row.traceId !== "string" || typeof row.inputHash !== "string" || typeof row.promptHash !== "string" ||
				typeof row.modelConfigurationHash !== "string" || typeof row.codeHash !== "string" || row.budgetConsumed !== true ||
				typeof row.at !== "string" || (row.kind !== "call_started" && recordOf(row.call) === undefined)) {
				throw new Error("phase24_checkpoint_call_invalid");
			}
			if (row.stage !== "capture" && row.stage !== "claim-review" && row.stage !== "workflow-m0" &&
				row.stage !== "workflow-m1" && row.stage !== "workflow-m2") throw new Error("phase24_checkpoint_stage_invalid");
			return row as unknown as Extract<Phase24CheckpointEvent, { kind: "call_started" }> |
				Extract<Phase24CheckpointEvent, { kind: "call_completed" }> | Extract<Phase24CheckpointEvent, { kind: "call_failed" }>;
		case "capture_completed":
			if (typeof row.jobId !== "string" || recordOf(row.result) === undefined || typeof row.at !== "string") throw new Error("phase24_checkpoint_capture_invalid");
			return row as unknown as Extract<Phase24CheckpointEvent, { kind: "capture_completed" }>;
		case "candidate_review_completed":
			if (typeof row.jobId !== "string" || recordOf(row.candidate) === undefined || typeof row.at !== "string") throw new Error("phase24_checkpoint_review_invalid");
			return row as unknown as Extract<Phase24CheckpointEvent, { kind: "candidate_review_completed" }>;
		case "workflow_completed":
			if (typeof row.jobId !== "string" || recordOf(row.workflow) === undefined || typeof row.at !== "string") throw new Error("phase24_checkpoint_workflow_invalid");
			return row as unknown as Extract<Phase24CheckpointEvent, { kind: "workflow_completed" }>;
		case "job_blocked":
			if (typeof row.jobId !== "string" || typeof row.stage !== "string" || typeof row.scenarioId !== "string" ||
				typeof row.reason !== "string" || typeof row.at !== "string") throw new Error("phase24_checkpoint_blocked_invalid");
			return row as unknown as Extract<Phase24CheckpointEvent, { kind: "job_blocked" }>;
		default: throw new Error("phase24_checkpoint_event_kind_invalid");
	}
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseJson(value: string): unknown {
	return JSON.parse(value) as unknown;
}

function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	return String(error);
}

function sha256(value: string): string {
	return createHash("sha256").update(value, "utf8").digest("hex");
}

function hashParts(values: readonly string[]): string {
	const hash = createHash("sha256");
	for (const value of values) {
		const bytes = Buffer.from(value, "utf8");
		hash.update(String(bytes.length));
		hash.update(":");
		hash.update(bytes);
	}
	return hash.digest("hex");
}
