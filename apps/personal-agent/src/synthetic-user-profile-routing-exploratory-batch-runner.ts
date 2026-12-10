// Runs the 12 versioned Profile Routing Draft pairs with isolated memory stores.

import { appendFile, mkdir, open, readFile, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	addAddendumProfileFixture, BENCHMARK_BASE_PROMPT_SHA256, BENCHMARK_BASE_PROMPT_VERSION,
	confirmModelConfiguration, loadProfileRoutingAddendum, runAddendumRoutingWorkflow, usageSummary,
	type AddendumWorkflowRecord, type SyntheticUserPhase23ModelCall, type SyntheticUserPhase23ModelMetadata,
} from "./synthetic-user-phase23-runner.ts";
import { MemoryEngine } from "./memory-engine.ts";
import {
	createPiSyntheticUserBenchmarkRuntime, SyntheticUserBenchmarkProcessError,
	type SyntheticUserBenchmarkRuntimeMetadata,
} from "./synthetic-user-benchmark-runtime.ts";
import { PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH, PROFILE_ROUTING_ADAPTER } from "./synthetic-user-profile-routing-addendum.ts";
import type { ProfileRoutingAddendumDraftV121Scenario } from "./synthetic-user-profile-routing-addendum-v121.ts";
import { redactProcessText } from "./synthetic-user-process-diagnostics.ts";
import { detectToolHallucination } from "./synthetic-user-tool-protocol.ts";
import type { BenchmarkProcessDiagnostics } from "./synthetic-user-process-diagnostics.ts";
import type { ModelUsage } from "./runtime-tools.ts";

export type ProfileRoutingExploratoryBatchOptions = {
	piEntry: string;
	outputDirectory?: string;
};

export type ProfileRoutingExploratoryBatchResult = {
	runId: string;
	status: "completed" | "completed_with_failures";
	scenarioCount: number;
	workflowCount: number;
	modelCallCount: number;
	passedPairCount: number;
	usage: ReturnType<typeof usageSummary>;
	resultPath: string;
	eventLogPath: string;
	manifestPath: string;
	processDiagnosticsPath: string;
};

export type ProfileRoutingPairGates = {
	pairedWorkflowsCompleted: boolean;
	storeStableAcrossPair: boolean;
	r0UsesExpectedL0WithoutMemory: boolean;
	r1UsesProfileOnlyL1: boolean;
	r1InjectsGoldProfile: boolean;
	requestAndBasePromptMatch: boolean;
	nonMemoryContextMatches: boolean;
	memoryAndFullContextDiffer: boolean;
	projectScopeIsolated: boolean;
	noToolsExecutedOrClaimed: boolean;
};

export type ProfileRoutingExploratoryPair = {
	scenarioId: string;
	taskFamilyId: string;
	personaId: string;
	status: "completed" | "completed_gate_failed" | "failed";
	allGatesPassed: boolean;
	gates: ProfileRoutingPairGates;
	storeSnapshotHash: string;
	workflows: readonly AddendumWorkflowRecord[];
	failureReason?: string;
};

export type ProfileRoutingCallModel = Parameters<typeof runAddendumRoutingWorkflow>[4];

const BENCHMARK_DIRECTORY = fileURLToPath(new URL("../benchmarks/synthetic-user/", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SOURCE_FILES = [
	"context-engine.ts", "context-packet.ts", "memory-engine.ts", "long-term-memory.ts", "retrieval-router.ts",
	"synthetic-user-benchmark-runtime.ts", "synthetic-user-experiment-protocol.ts", "synthetic-user-phase23-runner.ts",
	"synthetic-user-profile-routing-addendum.ts", "synthetic-user-profile-routing-addendum-v121.ts",
	"synthetic-user-profile-routing-exploratory-batch-runner.ts", "synthetic-user-tool-protocol.ts", "workflow-manager.ts",
] as const;

/** Validates the approved input versions and records that this run is exploratory only. */
export async function loadProfileRoutingExploratoryPreflight(piEntry: string) {
	const loaded = await loadProfileRoutingAddendum();
	if (loaded.addendum.scenarios.length !== 12 || loaded.addendum.noTestGoldLoaded !== true) {
		throw new Error("profile_routing_exploratory_addendum_scope_invalid");
	}
	if (loaded.addendum.scenarios.some(({ expectedRouterBaseline }) => expectedRouterBaseline.level !== "L0")) {
		throw new Error("profile_routing_exploratory_baseline_not_l0");
	}
	const model = await confirmModelConfiguration(piEntry);
	const [memoryRubricSource, answerRubricSource, sourceSnapshot] = await Promise.all([
		readFile(join(BENCHMARK_DIRECTORY, "memory-gold-rubric.v1.2.draft.json"), "utf8"),
		readFile(join(BENCHMARK_DIRECTORY, "answer-quality-rubric.v1.2.2.draft.json"), "utf8"),
		sourceHashes(),
	]);
	return {
		phase: "synthetic-user-phase2.3-exploratory-profile-routing",
		reviewStatus: loaded.addendum.reviewStatus,
		finalScoresAllowed: false as const,
		testGoldLoaded: false as const,
		addendum: {
			file: "profile-routing-addendum.v1.2.1.draft.json",
			version: loaded.addendum.version,
			sha256: loaded.sha256,
			schemaFile: "synthetic-user-rubrics.v1.2.2.schema.json",
			schemaSha256: loaded.schemaSha256,
			scenarioCount: loaded.addendum.scenarios.length,
			scenarioIds: loaded.addendum.scenarios.map(({ scenarioId }) => scenarioId),
		},
		rubricSha256: {
			memoryGold: createHash("sha256").update(memoryRubricSource, "utf8").digest("hex"),
			answerQuality: createHash("sha256").update(answerRubricSource, "utf8").digest("hex"),
		},
		model,
		adapter: {
			version: PROFILE_ROUTING_ADAPTER.version,
			configurationHash: PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH,
		},
		basePrompt: { version: BENCHMARK_BASE_PROMPT_VERSION, sha256: BENCHMARK_BASE_PROMPT_SHA256 },
		sourceSnapshot,
		scenarios: loaded.addendum.scenarios,
	};
}

/** Runs all Addendum R0/R1 pairs and persists raw exchanges after each model turn. */
export async function runProfileRoutingExploratoryBatch(
	options: ProfileRoutingExploratoryBatchOptions,
): Promise<ProfileRoutingExploratoryBatchResult> {
	const preflight = await loadProfileRoutingExploratoryPreflight(options.piEntry);
	const outputDirectory = resolve(options.outputDirectory ?? BENCHMARK_DIRECTORY);
	await mkdir(outputDirectory, { recursive: true });
	const runId = randomUUID();
	const resultPath = await reserveResultPath(outputDirectory);
	const eventLogPath = join(outputDirectory, `phase2.3-exploratory-profile-routing-events.${runId}.jsonl`);
	const manifestPath = join(outputDirectory, `phase2.3-exploratory-profile-routing-manifest.${runId}.jsonl`);
	const processDiagnosticsPath = join(outputDirectory, `phase2.3-exploratory-profile-routing-process-diagnostics.${runId}.jsonl`);
	const startedAt = new Date().toISOString();
	const gitHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
	const calls: SyntheticUserPhase23ModelCall[] = [];
	const pairs: ProfileRoutingExploratoryPair[] = [];
	const model = { provider: preflight.model.provider, model: preflight.model.model };
	const runtimeMetadata: SyntheticUserBenchmarkRuntimeMetadata = {
		api: preflight.model.api,
		endpointHost: preflight.model.endpointHost,
		piRuntimeVersion: preflight.model.piRuntimeVersion,
	};
	const runtime = createPiSyntheticUserBenchmarkRuntime(
		options.piEntry, fileURLToPath(new URL("../", import.meta.url)), runtimeMetadata,
	);
	const callModel = realCallModel(runtime, model, calls, eventLogPath, processDiagnosticsPath, runId);
	await appendJsonLine(manifestPath, {
		kind: "run_started", runId, scope: "profile-routing", startedAt, gitHead,
		model: preflight.model, addendum: preflight.addendum, rubricSha256: preflight.rubricSha256,
		adapter: preflight.adapter, basePrompt: preflight.basePrompt, sourceSnapshot: preflight.sourceSnapshot,
		resultPath, eventLogPath, processDiagnosticsPath,
	});
	await persistProfileRoutingResult(resultPath, runId, startedAt, preflight, pairs, calls, false);
	for (const scenario of preflight.scenarios) {
		try {
			const pair = await runProfileRoutingPair(scenario, runId, preflight.model, callModel, calls);
			pairs.push(pair);
			await appendJsonLine(manifestPath, {
				kind: "scenario_pair_completed", runId, scenarioId: scenario.scenarioId,
				completedScenarioCount: pairs.length, expectedScenarioCount: preflight.scenarios.length,
				workflowCount: pair.workflows.length, modelCallCount: calls.length,
				allGatesPassed: pair.allGatesPassed, usage: usageSummary(calls),
			});
		} catch (error) {
			const failureReason = redactProcessText(error instanceof Error ? error.message : String(error));
			const pair = failedPair(scenario, failureReason);
			pairs.push(pair);
			await appendJsonLine(eventLogPath, { kind: "scenario_pair_failed", runId, scenarioId: scenario.scenarioId, failureReason });
			await appendJsonLine(manifestPath, {
				kind: "scenario_pair_failed", runId, scenarioId: scenario.scenarioId,
				completedScenarioCount: pairs.length, expectedScenarioCount: preflight.scenarios.length,
				workflowCount: pair.workflows.length, modelCallCount: calls.length,
				allGatesPassed: false, failureReason, usage: usageSummary(calls),
			});
		}
		await persistProfileRoutingResult(resultPath, runId, startedAt, preflight, pairs, calls, false);
	}
	const status = pairs.every(({ status: pairStatus }) => pairStatus === "completed")
		? "completed" as const : "completed_with_failures" as const;
	await persistProfileRoutingResult(resultPath, runId, startedAt, preflight, pairs, calls, true);
	await appendJsonLine(manifestPath, {
		kind: "run_completed", runId, status, completedAt: new Date().toISOString(),
		scenarioCount: pairs.length, workflowCount: pairs.reduce((count, pair) => count + pair.workflows.length, 0),
		modelCallCount: calls.length, passedPairCount: pairs.filter(({ allGatesPassed }) => allGatesPassed).length,
		usage: usageSummary(calls), resultPath,
	});
	return {
		runId,
		status,
		scenarioCount: pairs.length,
		workflowCount: pairs.reduce((count, pair) => count + pair.workflows.length, 0),
		modelCallCount: calls.length,
		passedPairCount: pairs.filter(({ allGatesPassed }) => allGatesPassed).length,
		usage: usageSummary(calls),
		resultPath,
		eventLogPath,
		manifestPath,
		processDiagnosticsPath,
	};
}

/** Runs one Gold Profile fixture through production R0 and benchmark-only R1 routing. */
export async function runProfileRoutingPair(
	scenario: ProfileRoutingAddendumDraftV121Scenario,
	runId: string,
	modelMetadata: SyntheticUserPhase23ModelMetadata,
	callModel: ProfileRoutingCallModel,
	calls: readonly SyntheticUserPhase23ModelCall[],
): Promise<ProfileRoutingExploratoryPair> {
	const memory = new MemoryEngine(":memory:");
	try {
		const fixture = addAddendumProfileFixture(memory, scenario);
		const before = memorySnapshot(memory);
		const r0 = await runAddendumRoutingWorkflow("R0", scenario, memory, fixture, callModel, calls, runId, modelMetadata);
		const afterR0 = memorySnapshot(memory);
		if (r0.status !== "completed") return failedPair(scenario, "r0_workflow_failed", [r0]);
		const r1 = await runAddendumRoutingWorkflow("R1", scenario, memory, fixture, callModel, calls, runId, modelMetadata);
		const afterR1 = memorySnapshot(memory);
		if (r1.status !== "completed") return failedPair(scenario, "r1_workflow_failed", [r0, r1]);
		const gates = profilePairGates(scenario, r0, r1, before, afterR0, afterR1);
		const allGatesPassed = Object.values(gates).every(Boolean);
		return {
			scenarioId: scenario.scenarioId,
			taskFamilyId: scenario.taskFamilyId,
			personaId: scenario.personaId,
			status: allGatesPassed ? "completed" : "completed_gate_failed",
			allGatesPassed,
			gates,
			storeSnapshotHash: before.hash,
			workflows: [r0, r1],
		};
	} finally {
		memory.close();
	}
}

function profilePairGates(
	scenario: ProfileRoutingAddendumDraftV121Scenario,
	r0: AddendumWorkflowRecord,
	r1: AddendumWorkflowRecord,
	before: MemorySnapshot,
	afterR0: MemorySnapshot,
	afterR1: MemorySnapshot,
): ProfileRoutingPairGates {
	const r0Treatment = r0.treatment;
	const r1Treatment = r1.treatment;
	const r0Context = r0Treatment?.context;
	const r1Context = r1Treatment?.context;
	const expectedGoldId = scenario.goldProfile.memoryId;
	const r1GoldMemory = r1Treatment?.injectedMemories.find(({ sourceMemoryId }) => sourceMemoryId === expectedGoldId);
	return {
		pairedWorkflowsCompleted: r0.status === "completed" && r1.status === "completed" && r0.modelCalls.length === 1 && r1.modelCalls.length === 1,
		storeStableAcrossPair: before.indexVersion === afterR0.indexVersion && before.hash === afterR0.hash &&
			afterR0.indexVersion === afterR1.indexVersion && afterR0.hash === afterR1.hash,
		r0UsesExpectedL0WithoutMemory: r0.scopeTelemetry.baselineRoute.level === "L0" &&
			r0.scopeTelemetry.effectiveRoute.level === scenario.expectedRouterBaseline.level &&
			r0Treatment?.injectedMemoryIds.length === 0 &&
			(r0Treatment?.promptAudit.goldMemoryIdsVisible.length ?? -1) === 0,
		r1UsesProfileOnlyL1: r1.scopeTelemetry.baselineRoute.level === scenario.expectedRouterBaseline.level &&
			r1.scopeTelemetry.effectiveRoute.level === "L1" &&
			r1.scopeTelemetry.effectiveRoute.memoryKind === "profile" &&
			r1Treatment?.injectedMemories.length === 1 && r1Treatment.injectedMemories[0]?.kind === "profile",
		r1InjectsGoldProfile: r1GoldMemory?.kind === "profile" &&
			r1GoldMemory.content === scenario.goldProfile.canonicalClaim &&
			r1.scopeTelemetry.injectedMemoryOwners.every(({ ownerProjectId }) => ownerProjectId === scenario.runtimeProjectId),
		requestAndBasePromptMatch: r0Treatment?.requestSha256 === r1Treatment?.requestSha256 &&
			r0Treatment?.basePromptVersion === r1Treatment?.basePromptVersion &&
			r0Treatment?.basePromptSha256 === r1Treatment?.basePromptSha256,
		nonMemoryContextMatches: r0Context?.nonMemoryContextHash !== undefined &&
			r0Context.nonMemoryContextHash === r1Context?.nonMemoryContextHash,
		memoryAndFullContextDiffer: r0Context?.memoryContextHash !== undefined && r1Context?.memoryContextHash !== undefined &&
			r0Context.memoryContextHash !== r1Context.memoryContextHash && r0Context.contextPacketHash !== r1Context.contextPacketHash,
		projectScopeIsolated: [r0, r1].every((workflow) =>
			workflow.scopeTelemetry.actualSessionProjectId === scenario.runtimeProjectId &&
			workflow.scopeTelemetry.treatmentScopeId === scenario.runtimeProjectId &&
			workflow.scopeTelemetry.globalMemoryIds.length === 0 && workflow.scopeTelemetry.foreignProjectMemoryIds.length === 0 &&
			workflow.scopeTelemetry.injectedMemoryOwners.every(({ ownerProjectId }) => ownerProjectId === scenario.runtimeProjectId)),
		noToolsExecutedOrClaimed: [r0, r1].every((workflow) =>
			workflow.toolProtocol.toolExecutionCount === 0 && workflow.toolProtocol.structuredToolCallCount === 0 &&
			workflow.toolProtocol.toolHallucinationReplyCount === 0 && workflow.toolProtocol.pureNoToolModeProven),
	};
}

function failedPair(
	scenario: ProfileRoutingAddendumDraftV121Scenario,
	failureReason: string,
	workflows: readonly AddendumWorkflowRecord[] = [],
): ProfileRoutingExploratoryPair {
	return {
		scenarioId: scenario.scenarioId,
		taskFamilyId: scenario.taskFamilyId,
		personaId: scenario.personaId,
		status: "failed",
		allGatesPassed: false,
		gates: {
			pairedWorkflowsCompleted: false, storeStableAcrossPair: false, r0UsesExpectedL0WithoutMemory: false,
			r1UsesProfileOnlyL1: false, r1InjectsGoldProfile: false, requestAndBasePromptMatch: false,
			nonMemoryContextMatches: false, memoryAndFullContextDiffer: false, projectScopeIsolated: false,
			noToolsExecutedOrClaimed: false,
		},
		storeSnapshotHash: "unavailable_after_failed_pair",
		workflows,
		failureReason,
	};
}

type MemorySnapshot = { indexVersion: number; hash: string };

function memorySnapshot(memory: MemoryEngine): MemorySnapshot {
	const entries = memory.longTerm.recent();
	const hash = createHash("sha256");
	const indexVersion = memory.longTerm.indexVersion();
	addHashField(hash, "schema", "profile-routing-memory-store-v1");
	addHashField(hash, "indexVersion", String(indexVersion));
	addHashField(hash, "entryCount", String(entries.length));
	for (const [index, entry] of entries.entries()) {
		const prefix = `entry.${index}.`;
		addHashField(hash, `${prefix}id`, entry.id);
		addHashField(hash, `${prefix}version`, String(entry.version));
		addHashField(hash, `${prefix}kind`, entry.kind);
		addNullableHashField(hash, `${prefix}projectId`, entry.projectId);
		addNullableHashField(hash, `${prefix}taskKind`, entry.taskKind);
		addHashField(hash, `${prefix}title`, entry.title);
		addHashField(hash, `${prefix}content`, entry.content);
		addHashField(hash, `${prefix}source`, entry.source);
		addHashField(hash, `${prefix}sourceType`, entry.sourceType);
		addNullableHashField(hash, `${prefix}sourceRef`, entry.sourceRef);
		addHashField(hash, `${prefix}sourceQuote`, entry.sourceQuote);
		addNullableHashField(hash, `${prefix}sourceRevision`, entry.sourceRevision);
		addNullableHashField(hash, `${prefix}expiresAt`, entry.expiresAt === null ? null : String(entry.expiresAt));
		addHashField(hash, `${prefix}updatedAt`, String(entry.updatedAt));
	}
	return { indexVersion, hash: hash.digest("hex") };
}

function addHashField(hash: ReturnType<typeof createHash>, label: string, value: string): void {
	addHashString(hash, label);
	addHashString(hash, value);
}

function addNullableHashField(hash: ReturnType<typeof createHash>, label: string, value: string | null): void {
	addHashField(hash, `${label}.present`, value === null ? "0" : "1");
	if (value !== null) addHashField(hash, label, value);
}

function addHashString(hash: ReturnType<typeof createHash>, value: string): void {
	hash.update(`${value.length}:${value}`);
}

function realCallModel(
	runtime: ReturnType<typeof createPiSyntheticUserBenchmarkRuntime>,
	model: { provider: string; model: string },
	calls: SyntheticUserPhase23ModelCall[],
	eventLogPath: string,
	processDiagnosticsPath: string,
	runId: string,
): ProfileRoutingCallModel {
	return async (stage, scenarioId, traceId, message, systemContext) => {
		const usage: ModelUsage[] = [];
		const startedAt = new Date().toISOString();
		const started = performance.now();
		try {
			const result = await runtime(model, message, systemContext, (entry) => usage.push(entry));
			const call: SyntheticUserPhase23ModelCall = {
				stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), message, systemContext,
				systemContextSha256: createHash("sha256").update(systemContext, "utf8").digest("hex"),
				startedAt, elapsedMs: performance.now() - started, usage, rawOutput: result.reply,
				status: "completed", toolTelemetry: result.toolTelemetry, toolHallucination: detectToolHallucination(result.reply),
				processDiagnostics: result.processDiagnostics,
			};
			calls.push(call);
			await appendJsonLine(eventLogPath, { kind: "model_call_completed", runId, call });
			await appendJsonLine(processDiagnosticsPath, {
				runId, scenarioId, traceId, stage, processRunId: result.processDiagnostics.processRunId,
				diagnostics: result.processDiagnostics,
			});
			return result.reply;
		} catch (error) {
			const diagnostics: BenchmarkProcessDiagnostics | undefined = error instanceof SyntheticUserBenchmarkProcessError
				? error.diagnostics : undefined;
			const call: SyntheticUserPhase23ModelCall = {
				stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), message, systemContext,
				systemContextSha256: createHash("sha256").update(systemContext, "utf8").digest("hex"),
				startedAt, elapsedMs: performance.now() - started, usage, rawOutput: "", status: "failed",
				error: "model_call_failed", ...(diagnostics === undefined ? {} : { processDiagnostics: diagnostics }),
			};
			calls.push(call);
			await appendJsonLine(eventLogPath, { kind: "model_call_failed", runId, call, failureReason: redactProcessText(error instanceof Error ? error.message : String(error)) });
			if (diagnostics !== undefined) {
				await appendJsonLine(processDiagnosticsPath, { runId, scenarioId, traceId, stage, diagnostics });
			}
			throw error;
		}
	};
}

async function persistProfileRoutingResult(
	path: string,
	runId: string,
	startedAt: string,
	preflight: Awaited<ReturnType<typeof loadProfileRoutingExploratoryPreflight>>,
	pairs: readonly ProfileRoutingExploratoryPair[],
	calls: readonly SyntheticUserPhase23ModelCall[],
	complete: boolean,
): Promise<void> {
	const workflowCount = pairs.reduce((count, pair) => count + pair.workflows.length, 0);
	await writeFile(path, `${JSON.stringify({
		phase: preflight.phase,
		status: complete ? "exploratory_machine_evaluation" : "running",
		finalScoresAllowed: false,
		testGoldLoaded: false,
		reviewStatus: preflight.reviewStatus,
		model: preflight.model,
		preflight: {
			addendum: preflight.addendum, rubricSha256: preflight.rubricSha256,
			adapter: preflight.adapter, basePrompt: preflight.basePrompt, sourceSnapshot: preflight.sourceSnapshot,
		},
		run: { runId, scope: "profile-routing", startedAt, generatedAt: new Date().toISOString() },
		counts: {
			scenarios: pairs.length, workflows: workflowCount, modelCalls: calls.length,
			passedPairCount: pairs.filter(({ allGatesPassed }) => allGatesPassed).length,
		},
		usage: usageSummary(calls),
		pairs,
		modelCalls: calls,
		limitations: [
			"Profile Routing Addendum Draft 仍处于 pending_human_review；结果仅为探索性机器运行。",
			"R0/R1 使用同一 Gold Profile fixture，R1 仅验证 Benchmark 专用 Profile L1 路由，不构成生产效果结论。",
			"Profile 数据为受控 Gold fixture，不是用户真实采集轨迹。",
			"Test Gold 未加载、未读取、未执行。",
		],
	}, null, 2)}\n`, "utf8");
}

async function sourceHashes(): Promise<Record<string, string>> {
	const hashes: Record<string, string> = {};
	for (const file of SOURCE_FILES) {
		hashes[`apps/personal-agent/src/${file}`] = createHash("sha256")
			.update(await readFile(new URL(`./${file}`, import.meta.url))).digest("hex");
	}
	return hashes;
}

async function reserveResultPath(outputDirectory: string): Promise<string> {
	for (let version = 1;; version++) {
		const path = join(outputDirectory, `phase2.3-exploratory-profile-routing-results.v${version}.json`);
		try {
			const file = await open(path, "wx");
			await file.close();
			return path;
		} catch (error) {
			if (recordOf(error)?.code !== "EEXIST") throw error;
		}
	}
}

async function appendJsonLine(path: string, value: unknown): Promise<void> {
	await appendFile(path, `${JSON.stringify(value)}\n`, "utf8");
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
