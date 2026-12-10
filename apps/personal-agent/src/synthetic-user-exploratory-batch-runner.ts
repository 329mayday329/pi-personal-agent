// Runs exploratory synthetic-user batches with frozen Draft inputs and durable per-call checkpoints.

import { appendFile, mkdir, open, readFile, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelUsage } from "./runtime-tools.ts";
import type { EvaluationModel } from "./pi-runtime.ts";
import {
	captureScenario, confirmModelConfiguration, runWorkflow, usageSummary,
	type ModelCall, type ScenarioCapture,
	type SyntheticUserPhase23ModelMetadata, type UsageSummary, type WorkflowRecord,
} from "./synthetic-user-phase23-runner.ts";
import {
	createPiSyntheticUserBenchmarkRuntime, SyntheticUserBenchmarkProcessError,
} from "./synthetic-user-benchmark-runtime.ts";
import { appendBenchmarkProcessDiagnostic } from "./synthetic-user-process-diagnostics.ts";
import { detectToolHallucination, summarizeToolProtocol } from "./synthetic-user-tool-protocol.ts";
import { loadSyntheticUserSplit } from "./synthetic-user-suite-loader.ts";
import type { BenchmarkSplit, SyntheticUserScenario, SyntheticUserSuite } from "./synthetic-user-benchmark-config.ts";

export type SyntheticUserExploratoryScope = Exclude<BenchmarkSplit, "test">;
export type SyntheticUserExploratoryPreflight = {
	scope: SyntheticUserExploratoryScope;
	createdAt: string;
	resultClass: "exploratory_machine_evaluation";
	finalScoresAllowed: false;
	testSplitLoaded: false;
	rubrics: {
		memoryGold: { file: string; sha256: string; reviewStatus: "pending_human_review" };
		answerQuality: { file: string; sha256: string; reviewStatus: "pending_human_review" };
		schema: { file: string; sha256: string };
	};
	dataset: { file: string; sha256: string; scenarioCount: number; supportedCount: number; unsupportedCount: number };
};

export type SyntheticUserExploratoryBatchOptions = {
	scope: SyntheticUserExploratoryScope;
	piEntry: string;
	outputDirectory?: string;
	freezeFile?: string;
};

export type SyntheticUserValidationFreeze = {
	phase: "synthetic-user-phase2.3-validation-freeze";
	status: "configuration_frozen";
	finalScoresAllowed: false;
	testSplitLoaded: false;
	createdAt: string;
	trainRunId: string;
	trainResultPath: string;
	model: SyntheticUserPhase23ModelMetadata;
	sourceSnapshot: Readonly<Record<string, string>>;
	datasetSha256: string;
	rubricSha256: { memoryGold: string; answerQuality: string; schema: string };
	basePromptVersion: string;
	basePromptSha256: string;
};

export type SyntheticUserExploratoryBatchResult = {
	runId: string;
	scope: SyntheticUserExploratoryScope;
	status: "completed";
	scenarioCount: number;
	workflowRunCount: number;
	modelCallCount: number;
	usage: UsageSummary;
	resultPath: string;
	eventLogPath: string;
	manifestPath: string;
	processDiagnosticsPath: string;
};

type RubricIdentity = { file: string; sha256: string; reviewStatus: "pending_human_review" };
type RubricSchemaIdentity = { file: string; sha256: string };
type ModelRuntime = ReturnType<typeof createPiSyntheticUserBenchmarkRuntime>;
type ExploratoryWorkflow = WorkflowRecord & {
	causalEvaluationEligible: boolean;
	capabilityStatus?: string;
};

const BENCHMARK_DIRECTORY = fileURLToPath(new URL("../benchmarks/synthetic-user/", import.meta.url));
const EXPECTED_HASHES = {
	trainSuite: "366fa48c73ef282118fefcefd07223b68fbfb5c0a34b6bece0ba6428d1ad0662",
	validationSuite: "cf1f3fa3989267518f1096396ed457a4d5c6f1c3aa5156a588ac1895e45efb2b",
	memoryGold: "5a862a170df7f423aa13f92b1a0cbcbb30d743f2e96f67e001855f208dacc424",
	answerQuality: "090e20ce9ed9fe5a2dc3f9a10fe903696b36ed319c5f2dc49092ff4f7fcd0fa8",
	rubricSchema: "942077a5d899ab03f9c97089e5d3cecd3cb1d8c2197e56e4ee73db526c0e5537",
} as const;
const RUBRIC_FILES = {
	memoryGold: "memory-gold-rubric.v1.2.draft.json",
	answerQuality: "answer-quality-rubric.v1.2.2.draft.json",
	schema: "synthetic-user-rubrics.v1.2.2.schema.json",
} as const;
const SOURCE_FILES = [
	"synthetic-user-phase23-runner.ts", "synthetic-user-exploratory-batch-runner.ts",
	"synthetic-user-benchmark-runtime.ts", "synthetic-user-experiment-protocol.ts", "memory-capture.ts",
	"memory-engine.ts", "memory-candidate-store.ts", "long-term-memory.ts", "workflow-manager.ts",
	"context-engine.ts", "context-packet.ts", "retrieval-router.ts", "synthetic-user-claim-support.ts",
	"synthetic-user-suite-loader.ts", "synthetic-user-profile-routing-addendum.ts",
] as const;
const BASE_PROMPT_VERSION = "memory-quality-v2.3.2-no-memory-tools-v1";
const BASE_PROMPT_SHA256 = "d70d594fd1045456b3412c02aacd406b3872e36dc04ffa100492fc4eb145ca49";

/** Freezes the current source and model configuration after a completed Train batch. */
export async function createSyntheticUserValidationFreeze(
	trainResultPath: string,
	piEntry: string,
	outputDirectory = BENCHMARK_DIRECTORY,
): Promise<{ freezePath: string; freeze: SyntheticUserValidationFreeze }> {
	const trainPath = resolve(trainResultPath);
	const trainResult = recordOf(JSON.parse(await readFile(trainPath, "utf8")));
	const trainRunId = assertTrainResultFreezeable(trainResult);
	const preflight = await loadSyntheticUserExploratoryPreflight("validation");
	const model = await confirmModelConfiguration(piEntry);
	const sourceSnapshot = await sourceHashes(dirname(fileURLToPath(import.meta.url)));
	const trainedModel = recordOf(trainResult?.model);
	assertSameModelConfiguration(trainedModel, model);
	await mkdir(resolve(outputDirectory), { recursive: true });
	const freeze: SyntheticUserValidationFreeze = {
		phase: "synthetic-user-phase2.3-validation-freeze", status: "configuration_frozen",
		finalScoresAllowed: false, testSplitLoaded: false, createdAt: new Date().toISOString(),
		trainRunId, trainResultPath: trainPath, model, sourceSnapshot,
		datasetSha256: preflight.dataset.sha256,
		rubricSha256: {
			memoryGold: preflight.rubrics.memoryGold.sha256,
			answerQuality: preflight.rubrics.answerQuality.sha256,
			schema: preflight.rubrics.schema.sha256,
		},
		basePromptVersion: BASE_PROMPT_VERSION, basePromptSha256: BASE_PROMPT_SHA256,
	};
	const freezePath = await reserveFreezePath(resolve(outputDirectory));
	await writeFile(freezePath, `${JSON.stringify(freeze, null, 2)}\n`, "utf8");
	return { freezePath, freeze };
}

/** Verifies frozen Draft rubric hashes and loads only the requested non-Test input scope. */
export async function loadSyntheticUserExploratoryPreflight(
	scope: SyntheticUserExploratoryScope,
): Promise<SyntheticUserExploratoryPreflight> {
	const [memoryGold, answerQuality, schema] = await Promise.all([
		readHashedRubric(RUBRIC_FILES.memoryGold, EXPECTED_HASHES.memoryGold),
		readHashedRubric(RUBRIC_FILES.answerQuality, EXPECTED_HASHES.answerQuality),
		readHashedFile(RUBRIC_FILES.schema, EXPECTED_HASHES.rubricSchema),
	]);
	const file = `synthetic-user-suite.${scope}.v1.json`;
	const loaded = await loadSyntheticUserSplit(join(BENCHMARK_DIRECTORY, file), scope);
	if (loaded.kind === "invalid") throw new Error(`exploratory_suite_invalid:${loaded.issues.join(",")}`);
	const expectedHash = scope === "train" ? EXPECTED_HASHES.trainSuite : EXPECTED_HASHES.validationSuite;
	if (loaded.suiteSha256 !== expectedHash) throw new Error(`exploratory_suite_hash_mismatch:${scope}`);
	const unsupportedCount = loaded.suite.scenarios.filter(({ capabilityStatus }) => capabilityStatus !== "supported").length;
	const dataset = {
		file, sha256: loaded.suiteSha256, scenarioCount: loaded.suite.scenarios.length,
		supportedCount: loaded.suite.scenarios.length - unsupportedCount, unsupportedCount,
	};
	return {
		scope, createdAt: new Date().toISOString(), resultClass: "exploratory_machine_evaluation",
		finalScoresAllowed: false, testSplitLoaded: false,
		rubrics: {
			memoryGold: { file: RUBRIC_FILES.memoryGold, sha256: memoryGold.sha256, reviewStatus: "pending_human_review" },
			answerQuality: { file: RUBRIC_FILES.answerQuality, sha256: answerQuality.sha256, reviewStatus: "pending_human_review" },
			schema: { file: RUBRIC_FILES.schema, sha256: schema.sha256 },
		},
		dataset,
	};
}

/** Runs one frozen Draft-backed batch and appends every raw call and completed step before continuing. */
export async function runSyntheticUserExploratoryBatch(
	options: SyntheticUserExploratoryBatchOptions,
): Promise<SyntheticUserExploratoryBatchResult> {
	const preflight = await loadSyntheticUserExploratoryPreflight(options.scope);
	if (options.scope === "validation" && options.freezeFile === undefined) {
		throw new Error("exploratory_validation_freeze_required");
	}
	const modelMetadata = await confirmModelConfiguration(options.piEntry);
	const sourceDirectory = dirname(fileURLToPath(import.meta.url));
	const codeSnapshot = await sourceHashes(sourceDirectory);
	if (options.scope === "validation") {
		const freezeFile = options.freezeFile;
		if (freezeFile === undefined) throw new Error("exploratory_validation_freeze_required");
		await assertValidationFreeze(freezeFile, preflight, modelMetadata, codeSnapshot);
	}
	const outputDirectory = resolve(options.outputDirectory ?? BENCHMARK_DIRECTORY);
	await mkdir(outputDirectory, { recursive: true });
	const runId = randomUUID();
	const resultPath = await reserveResultPath(outputDirectory, options.scope);
	const eventLogPath = join(outputDirectory, `phase2.3-exploratory-${options.scope}-events.${runId}.jsonl`);
	const manifestPath = join(outputDirectory, `phase2.3-exploratory-${options.scope}-manifest.${runId}.jsonl`);
	const processDiagnosticsPath = join(outputDirectory, `phase2.3-exploratory-${options.scope}-process-diagnostics.${runId}.jsonl`);
	const startedAt = new Date().toISOString();
	const completedScenarioIds: string[] = [];
	const calls: ModelCall[] = [];
	const captures: ScenarioCapture[] = [];
	const workflows: ExploratoryWorkflow[] = [];
	const extractionReviews: Record<string, unknown>[] = [];
	const gitHead = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
	const runtime = createPiSyntheticUserBenchmarkRuntime(options.piEntry, process.cwd(), {
		api: modelMetadata.api, endpointHost: modelMetadata.endpointHost, piRuntimeVersion: modelMetadata.piRuntimeVersion,
	});
	const callModel = createModelCaller(runtime, modelMetadata, calls, runId, processDiagnosticsPath, eventLogPath);
	await appendManifest(manifestPath, {
		kind: "run_started", runId, startedAt, gitHead, scope: options.scope, preflight,
		model: modelMetadata, codeSnapshot, resultPath, eventLogPath, processDiagnosticsPath,
		promptVersion: "memory-quality-v2.3.2", basePromptVersion: BASE_PROMPT_VERSION,
		basePromptSha256: BASE_PROMPT_SHA256,
		finalScoresAllowed: false,
	});
	try {
		await runMemoryBatch(options.scope, preflight, runId, modelMetadata, callModel, calls, captures,
			workflows, extractionReviews, completedScenarioIds, eventLogPath, manifestPath);
		const generatedAt = new Date().toISOString();
		const result = {
			phase: "synthetic-user-phase2.3-exploratory-batch",
			status: "exploratory_machine_evaluation",
			finalScoresAllowed: false,
			model: modelMetadata,
			preflight,
			run: { runId, scope: options.scope, gitHead, startedAt, generatedAt, codeSnapshot },
			counts: {
				scenarios: completedScenarioIds.length, workflows: workflows.length, modelCalls: calls.length,
				captureTurns: captures.reduce((total, capture) => total + capture.records.length, 0),
			},
			usage: usageSummary(calls),
			captureResults: captures.map(({ scenario, persona, records, pendingContext, memory }) => ({
				scenarioId: scenario.scenarioId, personaId: persona.personaId, capabilityStatus: scenario.capabilityStatus,
				records, longTermMemories: memory.longTerm.recent(), pendingCandidates: memory.candidates.pending(),
				pendingContext: pendingContext ?? null,
			})),
			workflowResults: workflows,
			modelCalls: calls,
			toolProtocol: summarizeToolProtocol(calls),
			limitations: [
				"Draft Rubric 处于 pending_human_review；结果仅为探索性机器运行，不计算正式 Gold 分数。",
				"unsupported-capability 场景仍被运行以保留原始观察，但不得计入已支持能力的效果结论。",
				"scenario-004 因 Gold 主题泄漏保留运行记录，但排除在记忆因果主分析之外。",
				options.scope === "validation" ? "Validation 使用当前配置；Train 配置须在本次 Validation 前冻结。" : "Test Split 未加载、未读取、未运行。",
			],
		};
		await writeFile(resultPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
		await appendManifest(manifestPath, {
			kind: "run_completed", runId, status: "completed", generatedAt, scenarioCount: completedScenarioIds.length,
			workflowRunCount: workflows.length, modelCallCount: calls.length, usage: usageSummary(calls), resultPath,
		});
		return {
			runId, scope: options.scope, status: "completed", scenarioCount: completedScenarioIds.length,
			workflowRunCount: workflows.length, modelCallCount: calls.length, usage: usageSummary(calls),
			resultPath, eventLogPath, manifestPath, processDiagnosticsPath,
		};
	} catch (error) {
		const failureReason = error instanceof Error ? error.message : String(error);
		await writeFile(resultPath, `${JSON.stringify({
			phase: "synthetic-user-phase2.3-exploratory-batch", status: "failed", resultClass: "exploratory_machine_evaluation",
			finalScoresAllowed: false, preflight, run: { runId, scope: options.scope, gitHead, startedAt, codeSnapshot },
			completedScenarioIds, counts: { workflows: workflows.length, modelCalls: calls.length },
			usage: usageSummary(calls), captureResults: captures.map(({ scenario, persona, records, pendingContext, memory }) => ({
				scenarioId: scenario.scenarioId, personaId: persona.personaId, capabilityStatus: scenario.capabilityStatus,
				records, longTermMemories: memory.longTerm.recent(), pendingCandidates: memory.candidates.pending(),
				pendingContext: pendingContext ?? null,
			})), workflowResults: workflows, modelCalls: calls, failureReason,
		}, null, 2)}\n`, "utf8");
		await appendManifest(manifestPath, {
			kind: "run_failed", runId, failedAt: new Date().toISOString(), completedScenarioIds,
			modelCallCount: calls.length, workflowRunCount: workflows.length,
			error: failureReason, resultPath,
		});
		throw error;
	} finally {
		for (const capture of captures) capture.memory.close();
	}
}

async function runMemoryBatch(
	split: Exclude<BenchmarkSplit, "test">,
	preflight: SyntheticUserExploratoryPreflight,
	runId: string,
	modelMetadata: SyntheticUserPhase23ModelMetadata,
	callModel: ReturnType<typeof createModelCaller>,
	calls: ModelCall[],
	captures: ScenarioCapture[],
	workflows: ExploratoryWorkflow[],
	extractionReviews: Record<string, unknown>[],
	completedScenarioIds: string[],
	eventLogPath: string,
	manifestPath: string,
): Promise<void> {
	const file = `synthetic-user-suite.${split}.v1.json`;
	const loaded = await loadSyntheticUserSplit(join(BENCHMARK_DIRECTORY, file), split);
	if (loaded.kind === "invalid") throw new Error(`exploratory_suite_invalid:${loaded.issues.join(",")}`);
	const expectedHash = split === "train" ? EXPECTED_HASHES.trainSuite : EXPECTED_HASHES.validationSuite;
	if (loaded.suiteSha256 !== expectedHash) throw new Error(`exploratory_suite_hash_mismatch:${split}`);
	const suite = loaded.suite;
	for (const scenario of suite.scenarios) {
		const persona = findPersona(suite, scenario);
		const capture = await captureScenario(runId, scenario, persona, callModel, extractionReviews);
		captures.push(capture);
		await appendEvent(eventLogPath, {
			kind: "memory_capture_completed", scenarioId: scenario.scenarioId,
			capabilityStatus: scenario.capabilityStatus, historyRecords: capture.records,
			longTermMemories: capture.memory.longTerm.recent(), pendingCandidates: capture.memory.candidates.pending(),
			pendingContext: capture.pendingContext ?? null,
		});
		for (const evaluation of scenario.evaluationTasks) {
			for (const group of ["M0", "M1", "M2"] as const) {
				const workflow = {
					...await runWorkflow(group, capture, evaluation, callModel, calls, runId, modelMetadata),
					causalEvaluationEligible: scenario.scenarioId !== "scenario-004" && scenario.capabilityStatus === "supported",
					capabilityStatus: scenario.capabilityStatus,
				};
				workflows.push(workflow);
				await appendEvent(eventLogPath, { kind: "workflow_completed", workflow });
			}
		}
		completedScenarioIds.push(scenario.scenarioId);
		await appendManifest(manifestPath, {
			kind: "scenario_completed", scenarioId: scenario.scenarioId, completedScenarioCount: completedScenarioIds.length,
			expectedScenarioCount: suite.scenarios.length, workflowRunCount: workflows.length,
			modelCallCount: calls.length, usage: usageSummary(calls),
		});
	}
	if (preflight.dataset?.scenarioCount !== suite.scenarios.length) throw new Error("exploratory_dataset_count_changed_during_run");
}

function createModelCaller(
	runtime: ModelRuntime,
	modelMetadata: SyntheticUserPhase23ModelMetadata,
	calls: ModelCall[],
	runId: string,
	processDiagnosticsPath: string,
	eventLogPath: string,
): (stage: ModelCall["stage"], scenarioId: string, traceId: string | undefined, message: string, systemContext: string) => Promise<string> {
	const model: EvaluationModel = { provider: modelMetadata.provider, model: modelMetadata.model };
	return async (stage, scenarioId, traceId, message, systemContext) => {
		const usage: ModelUsage[] = [];
		const startedAt = new Date().toISOString();
		const start = performance.now();
		let result: Awaited<ReturnType<ModelRuntime>>;
		try {
			result = await runtime(model, message, systemContext, (event) => usage.push(event));
		} catch (error) {
			const processDiagnostics = error instanceof SyntheticUserBenchmarkProcessError ? error.diagnostics : undefined;
			const call: ModelCall = {
				stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), message, systemContext,
				systemContextSha256: createHash("sha256").update(systemContext, "utf8").digest("hex"),
				startedAt, elapsedMs: performance.now() - start, usage, rawOutput: "", status: "failed",
				error: "model_call_failed", ...(processDiagnostics === undefined ? {} : { processDiagnostics }),
			};
			calls.push(call);
			await appendEvent(eventLogPath, { kind: "model_call_failed", runId, call });
			if (processDiagnostics !== undefined) {
				await appendBenchmarkProcessDiagnostic(processDiagnosticsPath, {
					runId, stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), status: "failed", diagnostics: processDiagnostics,
				});
			}
			throw new Error(`synthetic_benchmark_model_call_failed; diagnostics=${processDiagnosticsPath}`);
		}
		const call: ModelCall = {
			stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), message, systemContext,
			systemContextSha256: createHash("sha256").update(systemContext, "utf8").digest("hex"),
			startedAt, elapsedMs: performance.now() - start, usage, rawOutput: result.reply, status: "completed",
			toolTelemetry: result.toolTelemetry, toolHallucination: detectToolHallucination(result.reply),
			processDiagnostics: result.processDiagnostics,
		};
		calls.push(call);
		await appendEvent(eventLogPath, { kind: "model_call_completed", runId, call });
		await appendBenchmarkProcessDiagnostic(processDiagnosticsPath, {
			runId, stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), status: "completed",
			diagnostics: result.processDiagnostics,
		});
		return result.reply;
	};
}

function findPersona(suite: SyntheticUserSuite, scenario: SyntheticUserScenario): SyntheticUserSuite["personas"][number] {
	const persona = suite.personas.find(({ personaId }) => personaId === scenario.personaId);
	if (persona === undefined) throw new Error(`synthetic_persona_missing:${scenario.personaId}`);
	return persona;
}

async function readHashedRubric(file: string, expectedSha256: string): Promise<RubricIdentity> {
	const source = await readFile(join(BENCHMARK_DIRECTORY, file), "utf8");
	const sha256 = createHash("sha256").update(source, "utf8").digest("hex");
	if (sha256 !== expectedSha256) throw new Error(`exploratory_rubric_hash_mismatch:${file}`);
	const rubric = recordOf(JSON.parse(source));
	const reviewPolicy = rubric === undefined ? undefined : recordOf(rubric.reviewPolicy);
	if (rubric?.status !== "pending_human_review" || reviewPolicy?.finalScoresAllowed !== false) {
		throw new Error(`exploratory_rubric_status_invalid:${file}`);
	}
	return { file, sha256, reviewStatus: "pending_human_review" };
}

async function readHashedFile(file: string, expectedSha256: string): Promise<RubricSchemaIdentity> {
	const source = await readFile(join(BENCHMARK_DIRECTORY, file), "utf8");
	const sha256 = createHash("sha256").update(source, "utf8").digest("hex");
	if (sha256 !== expectedSha256) throw new Error(`exploratory_schema_hash_mismatch:${file}`);
	return { file, sha256 };
}

/** Rejects incomplete Train output before it can authorize a frozen Validation run. */
export function assertTrainResultFreezeable(value: unknown): string {
	const result = recordOf(value);
	const preflight = result === undefined ? undefined : recordOf(result.preflight);
	const dataset = preflight === undefined ? undefined : recordOf(preflight.dataset);
	const run = result === undefined ? undefined : recordOf(result.run);
	const counts = result === undefined ? undefined : recordOf(result.counts);
	if (result?.phase !== "synthetic-user-phase2.3-exploratory-batch" ||
		result.status !== "exploratory_machine_evaluation" || result.finalScoresAllowed !== false ||
		preflight?.scope !== "train" || preflight.testSplitLoaded !== false ||
		dataset?.sha256 !== EXPECTED_HASHES.trainSuite || dataset.scenarioCount !== 30 ||
		counts?.scenarios !== 30 || run === undefined || typeof run.runId !== "string") {
		throw new Error("exploratory_train_result_not_freezable");
	}
	return run.runId;
}

async function assertValidationFreeze(
	path: string,
	preflight: SyntheticUserExploratoryPreflight,
	model: SyntheticUserPhase23ModelMetadata,
	sourceSnapshot: Readonly<Record<string, string>>,
): Promise<void> {
	const freeze = recordOf(JSON.parse(await readFile(path, "utf8")));
	const frozenModel = freeze === undefined ? undefined : recordOf(freeze.model);
	const frozenRubrics = freeze === undefined ? undefined : recordOf(freeze.rubricSha256);
	const frozenSource = freeze === undefined ? undefined : recordOf(freeze.sourceSnapshot);
	if (freeze?.phase !== "synthetic-user-phase2.3-validation-freeze" || freeze.status !== "configuration_frozen" ||
		freeze.finalScoresAllowed !== false || freeze.testSplitLoaded !== false ||
		freeze.datasetSha256 !== preflight.dataset.sha256 ||
		frozenRubrics?.memoryGold !== preflight.rubrics.memoryGold.sha256 ||
		frozenRubrics.answerQuality !== preflight.rubrics.answerQuality.sha256 ||
		frozenRubrics.schema !== preflight.rubrics.schema.sha256 ||
		freeze.basePromptVersion !== BASE_PROMPT_VERSION || freeze.basePromptSha256 !== BASE_PROMPT_SHA256) {
		throw new Error("exploratory_validation_freeze_invalid");
	}
	assertSameModelConfiguration(frozenModel, model);
	if (frozenSource === undefined || Object.keys(frozenSource).length !== Object.keys(sourceSnapshot).length) {
		throw new Error("exploratory_validation_source_snapshot_mismatch");
	}
	for (const [file, sha256] of Object.entries(sourceSnapshot)) {
		if (frozenSource[file] !== sha256) throw new Error(`exploratory_validation_source_snapshot_mismatch:${file}`);
	}
}

function assertSameModelConfiguration(
	value: Record<string, unknown> | undefined,
	model: SyntheticUserPhase23ModelMetadata,
): void {
	if (value === undefined || value.provider !== model.provider || value.model !== model.model || value.api !== model.api ||
		value.endpointHost !== model.endpointHost || value.piRuntimeVersion !== model.piRuntimeVersion ||
		value.contextWindow !== model.contextWindow || value.reasoning !== model.reasoning ||
		value.temperature !== model.temperature || value.seed !== model.seed || value.maxOutputTokens !== model.maxOutputTokens) {
		throw new Error("exploratory_model_configuration_changed");
	}
}

async function sourceHashes(sourceDirectory: string): Promise<Record<string, string>> {
	const hashes: Record<string, string> = {};
	for (const file of SOURCE_FILES) {
		hashes[`apps/personal-agent/src/${file}`] = createHash("sha256")
			.update(await readFile(join(sourceDirectory, file))).digest("hex");
	}
	return hashes;
}

async function reserveResultPath(outputDirectory: string, scope: SyntheticUserExploratoryScope): Promise<string> {
	for (let version = 1;; version++) {
		const path = join(outputDirectory, `phase2.3-exploratory-${scope}-results.v${version}.json`);
		try {
			const file = await open(path, "wx");
			await file.close();
			return path;
		} catch (error) {
			if (recordOf(error)?.code !== "EEXIST") throw error;
		}
	}
}

async function reserveFreezePath(outputDirectory: string): Promise<string> {
	for (let version = 1;; version++) {
		const path = join(outputDirectory, `phase2.3-exploratory-validation-freeze.v${version}.json`);
		try {
			const file = await open(path, "wx");
			await file.close();
			return path;
		} catch (error) {
			if (recordOf(error)?.code !== "EEXIST") throw error;
		}
	}
}

async function appendEvent(path: string, event: Record<string, unknown>): Promise<void> {
	await appendFile(path, `${JSON.stringify(event)}\n`, "utf8");
}

async function appendManifest(path: string, event: Record<string, unknown>): Promise<void> {
	await appendEvent(path, event);
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: undefined;
}
