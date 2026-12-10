// Executes the isolated profile-route-009 R0/R1 Benchmark pair.

import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { open, readFile, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addAddendumProfileFixture, BENCHMARK_BASE_PROMPT_SHA256, BENCHMARK_BASE_PROMPT_VERSION,
	loadProfileRoutingAddendum, runAddendumRoutingWorkflow,
	type AddendumWorkflowRecord, type SyntheticUserPhase23ModelCall, type SyntheticUserPhase23ModelMetadata,
} from "./synthetic-user-phase23-runner.ts";
import { MemoryEngine } from "./memory-engine.ts";
import { createPiSyntheticUserBenchmarkRuntime, SyntheticUserBenchmarkProcessError,
	type SyntheticUserBenchmarkRuntimeMetadata, type SyntheticUserBenchmarkRuntimeResult,
} from "./synthetic-user-benchmark-runtime.ts";
import { PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH, PROFILE_ROUTING_ADAPTER } from "./synthetic-user-profile-routing-addendum.ts";
import type { ProfileRoutingAddendumDraftV121Scenario } from "./synthetic-user-profile-routing-addendum-v121.ts";
import { hashSyntheticUserContextPacket, type ContextPacketHashes } from "./synthetic-user-experiment-protocol.ts";
import { processArgumentIsRedacted, redactProcessText, type BenchmarkProcessDiagnostics } from "./synthetic-user-process-diagnostics.ts";
import { detectToolHallucination, summarizeToolProtocol, type BenchmarkToolTelemetry } from "./synthetic-user-tool-protocol.ts";
import type { MemoryEntry } from "./long-term-memory.ts";
import type { ModelUsage } from "./runtime-tools.ts";
import type { ContextBlock, ContextBlockMetadata, ContextPacket } from "./context-packet.ts";

export const PROFILE_RERUN_SCENARIO_ID = "profile-route-009";
export const PROFILE_RERUN_AUTHORIZATION_PHRASE = "批准重新运行 Qwen R0/R1";
export const PROFILE_RERUN_AUTHORIZATION_ENV = "PI_PERSONAL_AGENT_PROFILE_RERUN_CONVERSATION_APPROVAL";
export const PROFILE_RERUN_EXPECTED_PI_ENTRY = "C:/Users/jiangtonghui/AppData/Roaming/npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js";
export const PROFILE_RERUN_RESULT_FILES = [
	"phase2.3.2.3-profile-rerun-manifest.v1.json",
	"phase2.3.2.3-profile-rerun-results.v1.json",
	"PHASE2.3.2.3_QWEN_PROFILE_R0_R1_RERUN_REPORT.md",
] as const;

const PROFILE_RERUN_AUTHORIZATION_BRAND = Symbol("profile-rerun-authorization");

export type ProfileRerunAuthorization = {
	readonly [PROFILE_RERUN_AUTHORIZATION_BRAND]: true;
	kind: "current_conversation_and_operator_confirmed";
	authorizedAt: string;
};

export type ProfileRerunAuthorizationDecision =
	| { kind: "dry_run" }
	| { kind: "denied"; reason: "conversation_approval_missing" | "operator_confirmation_missing" }
	| { kind: "authorized"; authorization: ProfileRerunAuthorization };

export type ProfileRerunModelConfiguration = SyntheticUserPhase23ModelMetadata & {
	contextWindow: number;
	reasoning: boolean;
};

export type ProfileRerunPreflight = {
	phase: "2.3.2.3";
	scenario: ProfileRoutingAddendumDraftV121Scenario;
	addendumSha256: string;
	schemaSha256: string;
	inputSha256: Record<string, string>;
	sourceSha256: Record<string, string>;
	model: ProfileRerunModelConfiguration;
	piEntry: string;
	outputPaths: readonly string[];
	outputPathsAvailable: boolean;
	basePrompt: { version: string; sha256: string };
	adapter: { version: string; configurationHash: string };
	git: { branch: string; head: string; status: string };
};

export type ProfileRerunGateResults = {
	profileRoute009Only: boolean;
	exactlyTwoWorkflows: boolean | null;
	workflowStagesOnly: boolean;
	noTestSplitAccess: boolean;
	fixtureSeededOnce: boolean;
	initialIndexVersionIsOne: boolean;
	storeSnapshotStableBetweenWorkflows: boolean;
	r0UsesL0WithoutMemory: boolean;
	r1UsesProfileOnlyL1: boolean;
	matchingRequestPromptScopeAndTaskKind: boolean;
	matchingBudgetPolicyAndNonMemoryBlocks: boolean;
	nonMemoryHashesMatch: boolean;
	memoryHashesDiffer: boolean;
	fullPacketHashesDiffer: boolean;
	noGlobalOrForeignMemory: boolean;
	noToolExecutionOrPseudoToolText: boolean;
	usageAndProcessTraceCorrelated: boolean | null;
	diagnosticsAreRedacted: boolean | null;
};

export type ProfileRerunPairResult = {
	status: "completed" | "completed_gate_failed";
	workflowCount: number;
	realModelCallCount: number;
	fakeRuntimeCallCount: number;
	testSplitAccessed: false;
	fixture: {
		memoryId: string;
		ownerProjectId: string;
		indexVersionAfterSeed: number;
		storeSnapshotHashBeforeR0: string;
		storeSnapshotHashAfterR0: string;
		storeSnapshotHashBeforeR1: string | null;
		storeSnapshotHashAfterR1: string | null;
		writesBetweenR0AndR1: number | null;
	};
	hashes: {
		R0?: ContextPacketHashes;
		R1?: ContextPacketHashes;
	};
	gates: ProfileRerunGateResults;
	workflows: readonly AddendumWorkflowRecord[];
	modelCalls: readonly SyntheticUserPhase23ModelCall[];
	toolProtocol: ReturnType<typeof summarizeToolProtocol>;
	pureNoToolModeProven: boolean;
	failureReason?: string;
};

export type ProfileRerunDryRunResult = {
	kind: "dry_run";
	status: "passed" | "gate_failed";
	scenarioId: typeof PROFILE_RERUN_SCENARIO_ID;
	runId: null;
	realModelCalls: 0;
	fakeRuntimeCalls: number;
	preflight: ProfileRerunPreflight;
	pair: ProfileRerunPairResult;
	readyForExecution: boolean;
};

export type ProfileRerunExecutionResult = {
	kind: "executed";
	runId: string;
	manifestPath: string;
	resultsPath: string;
	reportPath: string;
	pair: ProfileRerunPairResult;
};

export type ProfileRerunModelConfigurationReader = (piEntry: string) => Promise<ProfileRerunModelConfiguration>;

type CallModel = Parameters<typeof runAddendumRoutingWorkflow>[4];
type StoreSnapshot = { indexVersion: number; hash: string; entries: readonly MemoryEntry[] };
type ProfileRerunResultFile = typeof PROFILE_RERUN_RESULT_FILES[number];
type PairProgress = {
	workflows: AddendumWorkflowRecord[];
	initialStore?: StoreSnapshot;
	afterR0?: StoreSnapshot;
	beforeR1?: StoreSnapshot;
	gates?: ProfileRerunGateResults;
	failureReason?: string;
};
type ReservedArtifact = { name: ProfileRerunResultFile; path: string; handle: Awaited<ReturnType<typeof open>> };

const EXPECTED_ENDPOINT = "https://xinqiaoai.xyz:15808/v1";
const EXPECTED_PI_VERSION = "1.6.0";
const EXPECTED_FILES = {
	addendum: "b3c858ec69f5489e5f31571704ec2399046b959b67371a263811fde63bdd56eb",
	schema: "942077a5d899ab03f9c97089e5d3cecd3cb1d8c2197e56e4ee73db526c0e5537",
	answerRubric: "090e20ce9ed9fe5a2dc3f9a10fe903696b36ed319c5f2dc49092ff4f7fcd0fa8",
	memoryRubric: "5a862a170df7f423aa13f92b1a0cbcbb30d743f2e96f67e001855f208dacc424",
} as const;
const EXPECTED_SOURCE_HASHES = {
	"context-engine.ts": "8c057c20b3340c2ba8e0d9de8cd18a039e00b49be94ba8ddfe106e7d87d591a7",
	"context-packet.ts": "8be7e14294bf14e0223764e3a8ba94d568ccdaa8a38ece6ac84a20b75df26293",
	"long-term-memory.ts": "e3aee700b689878f8346183307ca9df46cb8288808f84dafa943e42101d977aa",
	"memory-engine.ts": "0b377ec1be912c0249aadd19984f466bbee6a0c26b30858e2e20d46551a92e4d",
	"retrieval-router.ts": "e8e2ca2ba4357ee722cde6ea487180b4894194f4b3f0c45a213bc9d028f5e018",
	"synthetic-user-benchmark-runtime.ts": "3586c64c57192a3a89b964d72d7caf2407aaf2f40913f4a18cf74b997946415f",
	"synthetic-user-benchmark-telemetry.mjs": "28001651396dc91f7d951bbfd0fc479fc4e1d434a0a0d2f6485617dc8fdb3dbe",
	"synthetic-user-experiment-protocol.ts": "d7c0646880a836b96e1aee197b98173ee7f743da2d280ecab8409d7bff0f41da",
	"synthetic-user-phase23-runner.ts": "4b506b0b9203a6b002842bc08bbdb11286facb1f819e6eb96499a266819257d0",
	"synthetic-user-process-diagnostics.ts": "1720b23f8574c292c5c4460a2f2f2f19f10d4d855517c55ac028afbc1e758ff3",
	"synthetic-user-profile-routing-addendum.ts": "9e7eec07561957f21c0489837f2bd236e652f6eb76af72e0b6ff5b2f11c6a9b2",
	"synthetic-user-profile-routing-addendum-v121.ts": "6cf8c34984dbd7e88ab20fc820ea278f54391e1d96e73d159dbc4d6c394d63ed",
	"workflow-manager.ts": "5c66d0ca6acab1ff2e357c8017ce4585f7bdbd87e4967930447066d437c644be",
} as const;
const DEFAULT_TOOL_TELEMETRY: BenchmarkToolTelemetry = {
	registeredExtensionNames: ["synthetic-user-benchmark-telemetry"],
	registeredToolDefinitions: [],
	registeredToolDefinitionCount: 0,
	modelVisibleToolNames: [],
	modelVisibleToolCount: 0,
	toolExecutionCount: 0,
	structuredToolCallCount: 0,
	invalidStructuredCallCount: 0,
	successfulToolExecutionCount: 0,
};
const FAKE_MODEL_METADATA: SyntheticUserPhase23ModelMetadata = {
	provider: "fake",
	model: "profile-rerun-fake",
	api: "fake",
	endpointHost: "fake-runtime",
	piRuntimeVersion: "fake-runtime-v1",
	contextWindow: 128000,
	reasoning: false,
	temperature: "not_applicable",
	seed: "not_applicable",
	maxOutputTokens: "not_applicable",
};
const OUTPUT_DIRECTORY = fileURLToPath(new URL("../benchmarks/synthetic-user/", import.meta.url));
const FIXED_INPUT_FILES = {
	answerRubric: "../benchmarks/synthetic-user/answer-quality-rubric.v1.2.2.draft.json",
	memoryRubric: "../benchmarks/synthetic-user/memory-gold-rubric.v1.2.draft.json",
} as const;
const CODE_FILES = [
	"context-engine.ts",
	"context-packet.ts",
	"long-term-memory.ts",
	"memory-engine.ts",
	"retrieval-router.ts",
	"synthetic-user-benchmark-runtime.ts",
	"synthetic-user-benchmark-telemetry.mjs",
	"synthetic-user-context-hash-fake-runtime.ts",
	"synthetic-user-experiment-protocol.ts",
	"synthetic-user-phase23-runner.ts",
	"synthetic-user-phase232-preflight-fake-runtime.ts",
	"synthetic-user-process-diagnostics.ts",
	"synthetic-user-profile-routing-addendum.ts",
	"synthetic-user-profile-routing-addendum-v121.ts",
	"synthetic-user-profile-rerun-runner.ts",
	"synthetic-user-profile-rerun-cli.ts",
	"synthetic-user-suite-loader.ts",
	"synthetic-user-tool-protocol.ts",
	"workflow-manager.ts",
] as const;
const TEST_FILES = [
	"synthetic-user-benchmark-runtime.test.ts",
	"synthetic-user-context-hash-separation.test.ts",
	"synthetic-user-phase231-fake-runtime.test.ts",
	"synthetic-user-phase232-preflight.test.ts",
	"synthetic-user-profile-rerun-runner.test.ts",
] as const;

/** Resolves the CLI execution mode without treating command-line flags as authorization. */
export function decideProfileRerunAuthorization(
	executeRequested: boolean,
	conversationApproval: string | undefined,
	operatorConfirmation: string | undefined,
): ProfileRerunAuthorizationDecision {
	if (!executeRequested) return { kind: "dry_run" };
	if (conversationApproval !== PROFILE_RERUN_AUTHORIZATION_PHRASE) {
		return { kind: "denied", reason: "conversation_approval_missing" };
	}
	if (operatorConfirmation !== PROFILE_RERUN_AUTHORIZATION_PHRASE) {
		return { kind: "denied", reason: "operator_confirmation_missing" };
	}
	return {
		kind: "authorized",
		authorization: {
			[PROFILE_RERUN_AUTHORIZATION_BRAND]: true,
			kind: "current_conversation_and_operator_confirmed",
			authorizedAt: new Date().toISOString(),
		},
	};
}

/** Loads and verifies every frozen input without launching Pi or contacting a model. */
export async function loadProfileRerunPreflight(
	piEntry: string,
	readModelConfiguration: ProfileRerunModelConfigurationReader = readQwenModelConfiguration,
): Promise<ProfileRerunPreflight> {
	const loaded = await loadProfileRoutingAddendum();
	if (loaded.sha256 !== EXPECTED_FILES.addendum || loaded.schemaSha256 !== EXPECTED_FILES.schema) {
		throw new Error("profile_rerun_frozen_addendum_hash_mismatch");
	}
	const scenario = loaded.addendum.scenarios.find(({ scenarioId }) => scenarioId === PROFILE_RERUN_SCENARIO_ID);
	if (scenario === undefined) throw new Error("profile_rerun_scenario_missing");
	assertScenario(scenario);
	const inputSha256 = await verifyRubricHashes();
	const sourceSha256 = await verifyFrozenSourceHashes();
	const model = await readModelConfiguration(piEntry);
	assertModelConfiguration(model);
	const outputPaths = PROFILE_RERUN_RESULT_FILES.map((file) => join(OUTPUT_DIRECTORY, file));
	const outputPathsAvailable = (await Promise.all(outputPaths.map(pathIsAvailable))).every(Boolean);
	const git = gitSnapshot();
	return {
		phase: "2.3.2.3",
		scenario,
		addendumSha256: loaded.sha256,
		schemaSha256: loaded.schemaSha256,
		inputSha256,
		sourceSha256,
		model,
		piEntry: resolve(piEntry),
		outputPaths,
		outputPathsAvailable,
		basePrompt: { version: BENCHMARK_BASE_PROMPT_VERSION, sha256: BENCHMARK_BASE_PROMPT_SHA256 },
		adapter: { version: PROFILE_ROUTING_ADAPTER.version, configurationHash: PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH },
		git,
	};
}

/** Runs both workflows through the real Memory and Context paths with a deterministic Fake Runtime. */
export async function runProfileRerunDryRun(preflight: ProfileRerunPreflight): Promise<ProfileRerunDryRunResult> {
	const calls: SyntheticUserPhase23ModelCall[] = [];
	const progress: PairProgress = { workflows: [] };
	const pair = await runPair(preflight, "profile-rerun-dry-run", FAKE_MODEL_METADATA, fakeCallModel(calls), calls, progress, false);
	return {
		kind: "dry_run",
		status: pair.status === "completed" && allGatesPassed(pair.gates) ? "passed" : "gate_failed",
		scenarioId: PROFILE_RERUN_SCENARIO_ID,
		runId: null,
		realModelCalls: 0,
		fakeRuntimeCalls: calls.length,
		preflight,
		pair,
		readyForExecution: pair.status === "completed" && allGatesPassed(pair.gates) && preflight.outputPathsAvailable,
	};
}

/** Executes one authorized R0/R1 pair and writes only the three frozen result paths. */
export async function executeProfileRerun(
	preflight: ProfileRerunPreflight,
	authorization: ProfileRerunAuthorization,
): Promise<ProfileRerunExecutionResult> {
	if (authorization[PROFILE_RERUN_AUTHORIZATION_BRAND] !== true ||
		authorization.kind !== "current_conversation_and_operator_confirmed") {
		throw new Error("profile_rerun_authorization_required");
	}
	if (!preflight.outputPathsAvailable) throw new Error("profile_rerun_output_path_exists");
	const runId = randomUUID();
	const paths: Record<ProfileRerunResultFile, string> = {
		[PROFILE_RERUN_RESULT_FILES[0]]: join(OUTPUT_DIRECTORY, PROFILE_RERUN_RESULT_FILES[0]),
		[PROFILE_RERUN_RESULT_FILES[1]]: join(OUTPUT_DIRECTORY, PROFILE_RERUN_RESULT_FILES[1]),
		[PROFILE_RERUN_RESULT_FILES[2]]: join(OUTPUT_DIRECTORY, PROFILE_RERUN_RESULT_FILES[2]),
	};
	const artifacts = await reserveOutputFiles(paths, runId, authorization.authorizedAt);
	const model = { provider: preflight.model.provider, model: preflight.model.model };
	const runtimeMetadata: SyntheticUserBenchmarkRuntimeMetadata = {
		api: preflight.model.api, endpointHost: preflight.model.endpointHost, piRuntimeVersion: preflight.model.piRuntimeVersion,
	};
	const runtime = createPiSyntheticUserBenchmarkRuntime(preflight.piEntry, fileURLToPath(new URL("../", import.meta.url)), runtimeMetadata);
	const calls: SyntheticUserPhase23ModelCall[] = [];
	const progress: PairProgress = { workflows: [] };
	let pair: ProfileRerunPairResult;
	try {
		pair = await runPair(preflight, runId, preflight.model, realCallModel(runtime, model, calls), calls, progress, true);
	} catch (error) {
		pair = failedPair(preflight, progress, calls, error);
	}
	const codeSha256 = await currentCodeHashes();
	const git = gitSnapshot();
	const manifest = createRunManifest(preflight, authorization, runId, pair, codeSha256, git);
	const results = { phase: "2.3.2.3", runId, status: pair.status, preflight, pair, codeSha256, git };
	const report = renderRunReport(preflight, runId, authorization, pair, codeSha256, git);
	await finalizeOutputFiles(artifacts, manifest, results, report);
	return {
		kind: "executed", runId, manifestPath: paths[PROFILE_RERUN_RESULT_FILES[0]],
		resultsPath: paths[PROFILE_RERUN_RESULT_FILES[1]], reportPath: paths[PROFILE_RERUN_RESULT_FILES[2]], pair,
	};
}

async function readQwenModelConfiguration(piEntry: string): Promise<ProfileRerunModelConfiguration> {
	const resolvedPiEntry = resolve(piEntry);
	if (resolvedPiEntry.toLowerCase() !== resolve(PROFILE_RERUN_EXPECTED_PI_ENTRY).toLowerCase()) {
		throw new Error("profile_rerun_pi_entry_changed");
	}
	await stat(resolvedPiEntry);
	const profilePath = join(homedir(), ".pi", "agent", "models.json");
	const root = objectFromJson(await readFile(profilePath, "utf8"));
	const providers = objectFromValue(root.providers);
	const provider = objectFromValue(providers.xinqiaoai);
	const models = provider.models;
	if (!Array.isArray(models)) throw new Error("profile_rerun_model_configuration_invalid");
	const modelRecords = models.map(objectFromValue);
	const configuredModels = modelRecords.filter(({ id }) => id === "qwen4");
	if (configuredModels.length !== 1) throw new Error("profile_rerun_model_configuration_invalid");
	const configuredModel = configuredModels[0]!;
	const runtimePackage = objectFromJson(await readFile(join(dirname(resolvedPiEntry), "..", "..", "package.json"), "utf8"));
	const endpoint = new URL(EXPECTED_ENDPOINT);
	const model: ProfileRerunModelConfiguration = {
		provider: "xinqiaoai",
		model: "qwen4",
		api: "openai-completions",
		endpointHost: endpoint.host,
		piRuntimeVersion: requiredString(runtimePackage.version, "pi_runtime_version"),
		contextWindow: requiredNumber(configuredModel.contextWindow, "context_window"),
		reasoning: requiredBoolean(configuredModel.reasoning, "reasoning"),
		temperature: configuredModel.temperature === undefined ? "not_configured" : String(configuredModel.temperature),
		seed: configuredModel.seed === undefined ? "not_configured" : String(configuredModel.seed),
		maxOutputTokens: configuredModel.maxTokens === undefined ? "not_configured" : String(configuredModel.maxTokens),
	};
	if (provider.baseUrl !== EXPECTED_ENDPOINT || provider.api !== model.api || model.piRuntimeVersion !== EXPECTED_PI_VERSION ||
		configuredModel.temperature !== undefined || configuredModel.seed !== undefined ||
		configuredModel.maxTokens !== undefined) {
		throw new Error("profile_rerun_model_configuration_changed");
	}
	return model;
}

function assertModelConfiguration(model: ProfileRerunModelConfiguration): void {
	if (model.provider !== "xinqiaoai" || model.model !== "qwen4" || model.api !== "openai-completions" ||
		model.endpointHost !== "xinqiaoai.xyz:15808" || model.piRuntimeVersion !== EXPECTED_PI_VERSION ||
		model.contextWindow !== 128000 || !model.reasoning || model.temperature !== "not_configured" ||
		model.seed !== "not_configured" || model.maxOutputTokens !== "not_configured") {
		throw new Error("profile_rerun_model_configuration_changed");
	}
}

function assertScenario(scenario: ProfileRoutingAddendumDraftV121Scenario): void {
	if (scenario.personaId !== "addendum-persona-009" || scenario.runtimeProjectId !== "synthetic-addendum-persona-009" ||
		scenario.taskFamilyId !== "addendum-family-api-pagination-migration" || scenario.task.taskKind !== "conversation" ||
		scenario.task.message !== "给我一个把现有 REST API 从页码分页迁移到游标分页的实施计划。" ||
		scenario.goldProfile.memoryId !== "addendum-memory-009" || scenario.eligibleForProfileRouting !== true ||
		scenario.r1Policy !== "benchmark_profile_only_l1" || scenario.configurationVersion !== "profile-routing-adapter-v1" ||
		scenario.configurationHash !== PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH || scenario.expectedRouterBaseline.level !== "L0") {
		throw new Error("profile_rerun_frozen_scenario_changed");
	}
}

async function verifyRubricHashes(): Promise<Record<string, string>> {
	const answerPath = fileURLToPath(new URL(FIXED_INPUT_FILES.answerRubric, import.meta.url));
	const memoryPath = fileURLToPath(new URL(FIXED_INPUT_FILES.memoryRubric, import.meta.url));
	const [answerSource, memorySource] = await Promise.all([readFile(answerPath), readFile(memoryPath)]);
	const inputSha256 = {
		"answer-quality-rubric.v1.2.2.draft.json": hashBuffer(answerSource),
		"memory-gold-rubric.v1.2.draft.json": hashBuffer(memorySource),
	};
	if (inputSha256["answer-quality-rubric.v1.2.2.draft.json"] !== EXPECTED_FILES.answerRubric ||
		inputSha256["memory-gold-rubric.v1.2.draft.json"] !== EXPECTED_FILES.memoryRubric) {
		throw new Error("profile_rerun_frozen_rubric_hash_mismatch");
	}
	return inputSha256;
}

async function verifyFrozenSourceHashes(): Promise<Record<string, string>> {
	const sourceSha256: Record<string, string> = {};
	for (const [file, expectedHash] of Object.entries(EXPECTED_SOURCE_HASHES)) {
		const actualHash = hashBuffer(await readFile(new URL(`./${file}`, import.meta.url)));
		if (actualHash !== expectedHash) throw new Error(`profile_rerun_frozen_source_hash_mismatch:${file}`);
		sourceSha256[`apps/personal-agent/src/${file}`] = actualHash;
	}
	return sourceSha256;
}

async function readModelConfiguration(
	piEntry: string,
	reader: ProfileRerunModelConfigurationReader,
): Promise<ProfileRerunModelConfiguration> {
	const model = await reader(piEntry);
	assertModelConfiguration(model);
	return model;
}

async function runPair(
	preflight: ProfileRerunPreflight,
	runId: string,
	modelMetadata: SyntheticUserPhase23ModelMetadata,
	callModel: CallModel,
	calls: SyntheticUserPhase23ModelCall[],
	progress: PairProgress,
	realModelRun: boolean,
): Promise<ProfileRerunPairResult> {
	const memory = new MemoryEngine(":memory:");
	try {
		const fixture = addAddendumProfileFixture(memory, preflight.scenario);
		const initialStore = storeSnapshot(memory);
		progress.initialStore = initialStore;
		const fixtureSeededOnce = initialStore.entries.length === 1 && fixture.kind === "profile" &&
			fixture.projectId === preflight.scenario.runtimeProjectId && initialStore.indexVersion === 1;
		const r0 = await runAddendumRoutingWorkflow(
			"R0", preflight.scenario, memory, fixture, callModel, calls, runId, modelMetadata,
		);
		progress.workflows.push(r0);
		const afterR0 = storeSnapshot(memory);
		progress.afterR0 = afterR0;
		const r0Gates = inspectR0(r0, fixture, preflight, calls, afterR0, initialStore, realModelRun);
		progress.gates = r0Gates;
		if (!r0GatesPermitR1(r0Gates)) {
			progress.failureReason = "r0_gate_failed";
			return pairResult(preflight, progress, calls, initialStore, afterR0, null, null, r0Gates, realModelRun);
		}
		const beforeR1 = storeSnapshot(memory);
		progress.beforeR1 = beforeR1;
		if (beforeR1.indexVersion !== afterR0.indexVersion || beforeR1.hash !== afterR0.hash) {
			progress.failureReason = "memory_store_changed_between_workflows";
			return pairResult(preflight, progress, calls, initialStore, afterR0, beforeR1, null, r0Gates, realModelRun);
		}
		const r1 = await runAddendumRoutingWorkflow(
			"R1", preflight.scenario, memory, fixture, callModel, calls, runId, modelMetadata,
		);
		progress.workflows.push(r1);
		const afterR1 = storeSnapshot(memory);
		const gates = comparePair(r0Gates, r0, r1, fixture, preflight, calls, initialStore, afterR0, beforeR1, afterR1);
		progress.gates = gates;
		if (!allGatesPassed(gates)) progress.failureReason = "r1_or_pair_gate_failed";
		return pairResult(preflight, progress, calls, initialStore, afterR0, beforeR1, afterR1, gates, realModelRun);
	} finally {
		memory.close();
	}
}

function inspectR0(
	workflow: AddendumWorkflowRecord,
	fixture: MemoryEntry,
	preflight: ProfileRerunPreflight,
	calls: readonly SyntheticUserPhase23ModelCall[],
	afterR0: StoreSnapshot,
	initialStore: StoreSnapshot,
	realModelRun: boolean,
): ProfileRerunGateResults {
	const treatment = workflow.treatment;
	const packet = workflow.contextPacketSnapshot;
	const r0MemoryBlocks = packet?.packet.blocks.filter(isMemoryBlock) ?? [];
	return {
		profileRoute009Only: workflow.scenarioId === PROFILE_RERUN_SCENARIO_ID,
		exactlyTwoWorkflows: null,
		workflowStagesOnly: calls.length === 1 && calls.every(({ stage, scenarioId }) => stage === "workflow" && scenarioId === PROFILE_RERUN_SCENARIO_ID),
		noTestSplitAccess: true,
		fixtureSeededOnce: initialStore.entries.length === 1 && initialStore.entries[0]?.id === fixture.id &&
			initialStore.entries[0]?.kind === "profile" && initialStore.entries[0]?.projectId === preflight.scenario.runtimeProjectId,
		initialIndexVersionIsOne: initialStore.indexVersion === 1 && afterR0.indexVersion === 1,
		storeSnapshotStableBetweenWorkflows: afterR0.hash === initialStore.hash && afterR0.indexVersion === initialStore.indexVersion,
		r0UsesL0WithoutMemory: workflow.status === "completed" && workflow.scopeTelemetry.baselineRoute.level === "L0" &&
			workflow.scopeTelemetry.effectiveRoute.level === "L0" && treatment?.treatmentChanged === false &&
			workflow.scopeTelemetry.retrievedMemoryIds.length === 0 &&
			workflow.scopeTelemetry.injectedMemoryIds.length === 0 && treatment?.retrievedMemoryIds.length === 0 &&
			treatment.injectedMemoryIds.length === 0 && r0MemoryBlocks.length === 0,
		r1UsesProfileOnlyL1: false,
		matchingRequestPromptScopeAndTaskKind: packet?.taskKind === "conversation" &&
			packet.scopeId === preflight.scenario.runtimeProjectId && treatment?.scopeId === preflight.scenario.runtimeProjectId &&
			workflow.scopeTelemetry.expectedRuntimeProjectId === preflight.scenario.runtimeProjectId &&
			workflow.scopeTelemetry.actualSessionProjectId === preflight.scenario.runtimeProjectId &&
			treatment?.requestSha256 === packet.requestSha256 && packet.hashes.basePromptHash === BENCHMARK_BASE_PROMPT_SHA256,
		matchingBudgetPolicyAndNonMemoryBlocks: false,
		nonMemoryHashesMatch: false,
		memoryHashesDiffer: false,
		fullPacketHashesDiffer: false,
		noGlobalOrForeignMemory: workflow.scopeTelemetry.globalMemoryIds.length === 0 &&
			workflow.scopeTelemetry.foreignProjectMemoryIds.length === 0 && workflow.memories.every(({ id }) => id === fixture.id),
		noToolExecutionOrPseudoToolText: noToolExecution(calls),
		usageAndProcessTraceCorrelated: realModelRun ? realCallCorrelated(workflow) : null,
		diagnosticsAreRedacted: realModelRun ? workflow.modelCalls.length === 1 &&
			workflow.modelCalls.every(({ processDiagnostics }) => processDiagnostics !== undefined && diagnosticsAreRedacted(processDiagnostics)) : null,
	};
}

function comparePair(
	r0Gates: ProfileRerunGateResults,
	r0: AddendumWorkflowRecord,
	r1: AddendumWorkflowRecord,
	fixture: MemoryEntry,
	preflight: ProfileRerunPreflight,
	calls: readonly SyntheticUserPhase23ModelCall[],
	initialStore: StoreSnapshot,
	afterR0: StoreSnapshot,
	beforeR1: StoreSnapshot,
	afterR1: StoreSnapshot,
): ProfileRerunGateResults {
	const r0Packet = r0.contextPacketSnapshot;
	const r1Packet = r1.contextPacketSnapshot;
	const r0Treatment = r0.treatment;
	const r1Treatment = r1.treatment;
	const r1Memories = r1Treatment?.injectedMemories ?? [];
	const hashes = r0Packet === undefined || r1Packet === undefined ? undefined : [
		hashSyntheticUserContextPacket({
			packet: r0Packet.packet, taskKind: r0Packet.taskKind, scopeId: r0Packet.scopeId,
			request: preflight.scenario.task.message, basePromptVersion: r0Packet.basePromptVersion,
			basePromptSha256: r0Packet.basePromptSha256, injectedMemories: r0Treatment?.injectedMemories ?? [],
		}),
		hashSyntheticUserContextPacket({
			packet: r1Packet.packet, taskKind: r1Packet.taskKind, scopeId: r1Packet.scopeId,
			request: preflight.scenario.task.message, basePromptVersion: r1Packet.basePromptVersion,
			basePromptSha256: r1Packet.basePromptSha256, injectedMemories: r1Memories,
		}),
	] as const;
	const r1MemoryBlocks = r1Packet?.packet.blocks.filter(isMemoryBlock) ?? [];
	const toolCalls = [...r0.modelCalls, ...r1.modelCalls];
	const memoryVersionR0 = r0Packet?.packet.memoryIndexVersion;
	const memoryVersionR1 = r1Packet?.packet.memoryIndexVersion;
	return {
		profileRoute009Only: r0Gates.profileRoute009Only && r1.scenarioId === PROFILE_RERUN_SCENARIO_ID,
		exactlyTwoWorkflows: r0.status === "completed" && r1.status === "completed" &&
			r0.modelCalls.length === 1 && r1.modelCalls.length === 1 && calls.length === 2,
		workflowStagesOnly: r0Gates.workflowStagesOnly && calls.length === 2 &&
			calls.every(({ stage, scenarioId }) => stage === "workflow" && scenarioId === PROFILE_RERUN_SCENARIO_ID),
		noTestSplitAccess: true,
		fixtureSeededOnce: r0Gates.fixtureSeededOnce && initialStore.entries.length === 1 &&
			initialStore.entries[0]?.id === fixture.id && initialStore.entries[0]?.projectId === preflight.scenario.runtimeProjectId,
		initialIndexVersionIsOne: r0Gates.initialIndexVersionIsOne && memoryVersionR0 === 1 && memoryVersionR1 === 1,
		storeSnapshotStableBetweenWorkflows: r0Gates.storeSnapshotStableBetweenWorkflows &&
			afterR0.indexVersion === beforeR1.indexVersion && afterR0.hash === beforeR1.hash &&
			beforeR1.indexVersion === afterR1.indexVersion && beforeR1.hash === afterR1.hash,
		r0UsesL0WithoutMemory: r0Gates.r0UsesL0WithoutMemory,
		r1UsesProfileOnlyL1: r1.scopeTelemetry.baselineRoute.level === "L0" && r1.scopeTelemetry.effectiveRoute.level === "L1" &&
			r1.scopeTelemetry.effectiveRoute.memoryKind === "profile" && r1Treatment?.treatmentChanged === true &&
			r1.scopeTelemetry.adapterVersion === "profile-routing-adapter-v1" &&
			r1.scopeTelemetry.adapterConfigurationHash === PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH &&
			r1Memories.length === 1 && r1Memories[0]?.id === fixture.id && r1Memories[0]?.kind === "profile" &&
			r1Memories[0]?.sourceMemoryId === preflight.scenario.goldProfile.memoryId &&
			r1Memories[0]?.projectId === preflight.scenario.runtimeProjectId && r1MemoryBlocks.length === 1 &&
			r1.scopeTelemetry.retrievedMemoryIds.length === 1 && r1.scopeTelemetry.retrievedMemoryIds[0] === fixture.id &&
			r1.scopeTelemetry.injectedMemoryIds.length === 1 && r1.scopeTelemetry.injectedMemoryIds[0] === fixture.id,
		matchingRequestPromptScopeAndTaskKind: r0Treatment?.requestSha256 === r1Treatment?.requestSha256 &&
			r0Treatment?.requestSha256 === r0Packet?.requestSha256 && r0Packet?.requestSha256 === r1Packet?.requestSha256 &&
			r0Treatment?.basePromptSha256 === r1Treatment?.basePromptSha256 &&
			r0Treatment?.scopeId === preflight.scenario.runtimeProjectId && r1Treatment?.scopeId === preflight.scenario.runtimeProjectId &&
			r0Packet?.scopeId === preflight.scenario.runtimeProjectId && r1Packet?.scopeId === preflight.scenario.runtimeProjectId &&
			r1.scopeTelemetry.expectedRuntimeProjectId === preflight.scenario.runtimeProjectId &&
			r1.scopeTelemetry.actualSessionProjectId === preflight.scenario.runtimeProjectId &&
			r0Packet?.taskKind === "conversation" && r0Packet.taskKind === r1Packet?.taskKind &&
			r0Packet?.hashes.basePromptHash === BENCHMARK_BASE_PROMPT_SHA256 && r1Packet?.hashes.basePromptHash === BENCHMARK_BASE_PROMPT_SHA256,
		matchingBudgetPolicyAndNonMemoryBlocks: r0Packet !== undefined && r1Packet !== undefined &&
			sameBudgetPolicy(r0Packet.packet, r1Packet.packet) && sameNonMemoryBlocks(r0Packet.packet, r1Packet.packet),
		nonMemoryHashesMatch: hashes !== undefined && hashes[0].nonMemoryContextHash === hashes[1].nonMemoryContextHash &&
			r0Treatment?.context.nonMemoryContextHash === r1Treatment?.context.nonMemoryContextHash &&
			r0Packet?.hashes.nonMemoryContextHash === hashes[0].nonMemoryContextHash &&
			r1Packet?.hashes.nonMemoryContextHash === hashes[1].nonMemoryContextHash,
		memoryHashesDiffer: hashes !== undefined && hashes[0].memoryContextHash !== hashes[1].memoryContextHash &&
			r0Treatment?.context.memoryContextHash === hashes[0].memoryContextHash &&
			r1Treatment?.context.memoryContextHash === hashes[1].memoryContextHash,
		fullPacketHashesDiffer: hashes !== undefined && hashes[0].contextPacketHash !== hashes[1].contextPacketHash &&
			r0Treatment?.context.contextPacketHash === hashes[0].contextPacketHash &&
			r1Treatment?.context.contextPacketHash === hashes[1].contextPacketHash,
		noGlobalOrForeignMemory: r0Gates.noGlobalOrForeignMemory &&
			r1.scopeTelemetry.globalMemoryIds.length === 0 && r1.scopeTelemetry.foreignProjectMemoryIds.length === 0 &&
			r1.scopeTelemetry.retrievedMemoryOwners.every(({ ownerProjectId }) => ownerProjectId === preflight.scenario.runtimeProjectId) &&
			r1.scopeTelemetry.injectedMemoryOwners.every(({ ownerProjectId }) => ownerProjectId === preflight.scenario.runtimeProjectId),
		noToolExecutionOrPseudoToolText: r0Gates.noToolExecutionOrPseudoToolText &&
			toolCalls.every(({ toolTelemetry, rawOutput }) => toolTelemetry !== undefined && noToolsWereExposed(toolTelemetry) &&
				detectToolHallucination(rawOutput).unexecutedActionClaimCount === 0),
		usageAndProcessTraceCorrelated: calls.some(({ processDiagnostics }) => processDiagnostics !== undefined)
			? realCallCorrelated(r0) && realCallCorrelated(r1)
			: null,
		diagnosticsAreRedacted: calls.some(({ processDiagnostics }) => processDiagnostics !== undefined)
			? [r0, r1].every(({ modelCalls }) => modelCalls.length === 1 &&
				modelCalls.every(({ processDiagnostics }) => processDiagnostics !== undefined && diagnosticsAreRedacted(processDiagnostics)))
			: null,
	};
}

function pairResult(
	preflight: ProfileRerunPreflight,
	progress: PairProgress,
	calls: readonly SyntheticUserPhase23ModelCall[],
	initialStore: StoreSnapshot,
	afterR0: StoreSnapshot,
	beforeR1: StoreSnapshot | null,
	afterR1: StoreSnapshot | null,
	gates: ProfileRerunGateResults,
	realModelRun: boolean,
): ProfileRerunPairResult {
	const r0 = progress.workflows.find(({ group }) => group === "R0");
	const r1 = progress.workflows.find(({ group }) => group === "R1");
	const modelCalls = [...calls];
	const workflowCalls = modelCalls.filter(({ stage }) => stage === "workflow");
	const toolCalls = [...(r0?.modelCalls ?? []), ...(r1?.modelCalls ?? [])];
	const telemetry = summarizeToolProtocol(toolCalls);
	const noToolTelemetry = realModelRun && toolCalls.length === workflowCalls.length && telemetry.pureNoToolModeProven;
	const finalGates = {
		...gates,
		noToolExecutionOrPseudoToolText: gates.noToolExecutionOrPseudoToolText &&
			(!realModelRun || noToolTelemetry),
	};
	return {
		status: allGatesPassed(finalGates) && r1 !== undefined ? "completed" : "completed_gate_failed",
		workflowCount: progress.workflows.length,
		realModelCallCount: realModelRun ? workflowCalls.length : 0,
		fakeRuntimeCallCount: realModelRun ? 0 : workflowCalls.length,
		testSplitAccessed: false,
		fixture: {
			memoryId: preflight.scenario.goldProfile.memoryId,
			ownerProjectId: preflight.scenario.runtimeProjectId,
			indexVersionAfterSeed: initialStore.indexVersion,
			storeSnapshotHashBeforeR0: initialStore.hash,
			storeSnapshotHashAfterR0: afterR0.hash,
			storeSnapshotHashBeforeR1: beforeR1?.hash ?? null,
			storeSnapshotHashAfterR1: afterR1?.hash ?? null,
			writesBetweenR0AndR1: beforeR1 === null ? null : beforeR1.indexVersion - afterR0.indexVersion,
		},
		hashes: {
			...(r0?.contextPacketSnapshot === undefined ? {} : { R0: recomputeHashes(preflight, r0) }),
			...(r1?.contextPacketSnapshot === undefined ? {} : { R1: recomputeHashes(preflight, r1) }),
		},
		gates: finalGates,
		workflows: progress.workflows,
		modelCalls,
		toolProtocol: telemetry,
		pureNoToolModeProven: noToolTelemetry,
		...(progress.failureReason === undefined ? {} : { failureReason: progress.failureReason }),
	};
}

function recomputeHashes(preflight: ProfileRerunPreflight, workflow: AddendumWorkflowRecord): ContextPacketHashes {
	const snapshot = workflow.contextPacketSnapshot;
	if (snapshot === undefined) throw new Error("profile_rerun_context_packet_snapshot_missing");
	const computed = hashSyntheticUserContextPacket({
		packet: snapshot.packet,
		taskKind: snapshot.taskKind,
		scopeId: snapshot.scopeId,
		request: preflight.scenario.task.message,
		basePromptVersion: snapshot.basePromptVersion,
		basePromptSha256: snapshot.basePromptSha256,
		injectedMemories: workflow.treatment?.injectedMemories ?? [],
	});
	return computed;
}

function sameBudgetPolicy(left: ContextPacket, right: ContextPacket): boolean {
	const leftBudget = left.budget;
	const rightBudget = right.budget;
	if (leftBudget === undefined || rightBudget === undefined) return leftBudget === rightBudget;
	return leftBudget.maxInputTokens === rightBudget.maxInputTokens &&
		leftBudget.maxOutputTokens === rightBudget.maxOutputTokens &&
		leftBudget.safetyMarginTokens === rightBudget.safetyMarginTokens &&
		leftBudget.availableTokens === rightBudget.availableTokens;
}

function sameNonMemoryBlocks(left: ContextPacket, right: ContextPacket): boolean {
	const leftBlocks = left.blocks.filter((block) => !isMemoryBlock(block));
	const rightBlocks = right.blocks.filter((block) => !isMemoryBlock(block));
	if (!sameContextBlocks(leftBlocks, rightBlocks)) return false;
	const leftOmitted = left.budget?.omittedBlocks.filter((block) => !isMemoryBlock(block)) ?? [];
	const rightOmitted = right.budget?.omittedBlocks.filter((block) => !isMemoryBlock(block)) ?? [];
	return sameOmittedBlockMetadata(leftOmitted, rightOmitted);
}

function sameContextBlocks(left: readonly ContextBlock[], right: readonly ContextBlock[]): boolean {
	if (left.length !== right.length) return false;
	for (const [index, leftBlock] of left.entries()) {
		const rightBlock = right[index];
		if (rightBlock === undefined || leftBlock.kind !== rightBlock.kind || leftBlock.content !== rightBlock.content ||
			leftBlock.format !== rightBlock.format || leftBlock.sourceRef !== rightBlock.sourceRef ||
			leftBlock.sourceVersion !== rightBlock.sourceVersion || leftBlock.priority !== rightBlock.priority ||
			leftBlock.required !== rightBlock.required || leftBlock.placement !== rightBlock.placement ||
			leftBlock.tokenEstimate !== rightBlock.tokenEstimate || leftBlock.contentHash !== rightBlock.contentHash) return false;
	}
	return true;
}

function sameOmittedBlockMetadata(left: readonly ContextBlockMetadata[], right: readonly ContextBlockMetadata[]): boolean {
	if (left.length !== right.length) return false;
	for (const [index, leftBlock] of left.entries()) {
		const rightBlock = right[index];
		if (rightBlock === undefined || leftBlock.kind !== rightBlock.kind || leftBlock.format !== rightBlock.format ||
			leftBlock.sourceRef !== rightBlock.sourceRef || leftBlock.sourceVersion !== rightBlock.sourceVersion ||
			leftBlock.priority !== rightBlock.priority || leftBlock.required !== rightBlock.required ||
			leftBlock.placement !== rightBlock.placement || leftBlock.tokenEstimate !== rightBlock.tokenEstimate ||
			leftBlock.contentHash !== rightBlock.contentHash) return false;
	}
	return true;
}

function isMemoryBlock(block: Pick<ContextBlock, "kind">): boolean {
	return block.kind === "memories" || block.kind === "skills";
}

function realCallCorrelated(workflow: AddendumWorkflowRecord): boolean {
	if (workflow.modelCalls.length !== 1) return false;
	const call = workflow.modelCalls[0]!;
	const diagnostics = call.processDiagnostics;
	return diagnostics !== undefined && call.usage.length === diagnostics.usageEventCount &&
		diagnostics.requestStarted === true && diagnostics.requestCompleted === true && diagnostics.modelReplyReceived &&
		call.scenarioId === workflow.scenarioId && call.traceId === `${workflow.group}:${workflow.evaluationId}` &&
		workflow.traceId.length > 0 && call.toolTelemetry !== undefined;
}

function noToolExecution(calls: readonly SyntheticUserPhase23ModelCall[]): boolean {
	return calls.every(({ toolTelemetry, rawOutput }) => toolTelemetry !== undefined && noToolsWereExposed(toolTelemetry) &&
		detectToolHallucination(rawOutput).unexecutedActionClaimCount === 0);
}

function noToolsWereExposed(telemetry: BenchmarkToolTelemetry): boolean {
	return telemetry.registeredExtensionNames.length === 1 &&
		telemetry.registeredExtensionNames[0] === "synthetic-user-benchmark-telemetry" &&
		telemetry.registeredToolDefinitions.length === 0 && telemetry.registeredToolDefinitionCount === 0 &&
		telemetry.modelVisibleToolNames.length === 0 && telemetry.modelVisibleToolCount === 0 &&
		telemetry.structuredToolCallCount === 0 && telemetry.invalidStructuredCallCount === 0 &&
		telemetry.toolExecutionCount === 0 && telemetry.successfulToolExecutionCount === 0;
}

function diagnosticsAreRedacted(diagnostics: BenchmarkProcessDiagnostics): boolean {
	const fields = [
		diagnostics.command, diagnostics.cwd, diagnostics.stdoutRedacted, diagnostics.stderrRedacted,
		diagnostics.provider, diagnostics.model, diagnostics.api, diagnostics.endpointHost, diagnostics.piRuntimeVersion,
	];
	for (const field of fields) if (redactProcessText(field) !== field) return false;
	for (const argument of diagnostics.args) if (!processArgumentIsRedacted(argument)) return false;
	const errors = [diagnostics.spawnError, diagnostics.processError, diagnostics.protocolError, diagnostics.modelError];
	for (const error of errors) if (error !== null && redactProcessText(error) !== error) return false;
	return true;
}

function allGatesPassed(gates: ProfileRerunGateResults): boolean {
	return Object.values(gates).every((passed) => passed !== false);
}

function r0GatesPermitR1(gates: ProfileRerunGateResults): boolean {
	return gates.profileRoute009Only && gates.workflowStagesOnly && gates.noTestSplitAccess && gates.fixtureSeededOnce &&
		gates.initialIndexVersionIsOne && gates.storeSnapshotStableBetweenWorkflows && gates.r0UsesL0WithoutMemory &&
		gates.matchingRequestPromptScopeAndTaskKind && gates.noGlobalOrForeignMemory &&
		gates.noToolExecutionOrPseudoToolText && gates.usageAndProcessTraceCorrelated !== false &&
		gates.diagnosticsAreRedacted !== false;
}

function storeSnapshot(memory: MemoryEngine): StoreSnapshot {
	const entries = memory.longTerm.recent();
	const indexVersion = memory.longTerm.indexVersion();
	const hash = createHash("sha256");
	addHashField(hash, "schema", "profile-rerun-memory-store-v1");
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
	return { indexVersion, hash: hash.digest("hex"), entries };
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

function fakeCallModel(calls: SyntheticUserPhase23ModelCall[]): CallModel {
	return async (stage, scenarioId, traceId, message, systemContext) => {
		if (stage !== "workflow" || scenarioId !== PROFILE_RERUN_SCENARIO_ID) {
			throw new Error("profile_rerun_fake_runtime_scope_violation");
		}
		calls.push({
			stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), message, systemContext,
			systemContextSha256: createHash("sha256").update(systemContext, "utf8").digest("hex"),
			startedAt: "2026-12-10T00:00:00.000Z", elapsedMs: 0, usage: [], rawOutput: "Fake Runtime reply.",
			status: "completed", toolTelemetry: DEFAULT_TOOL_TELEMETRY,
		});
		return "Fake Runtime reply.";
	};
}

function realCallModel(
	runtime: ReturnType<typeof createPiSyntheticUserBenchmarkRuntime>,
	model: { provider: string; model: string },
	calls: SyntheticUserPhase23ModelCall[],
): CallModel {
	return async (stage, scenarioId, traceId, message, systemContext) => {
		if (stage !== "workflow" || scenarioId !== PROFILE_RERUN_SCENARIO_ID) {
			throw new Error("profile_rerun_runtime_scope_violation");
		}
		const usage: ModelUsage[] = [];
		const startedAt = new Date().toISOString();
		const start = performance.now();
		try {
			const result = await runtime(model, message, systemContext, (event) => usage.push(event));
			calls.push(modelCall(stage, scenarioId, traceId, message, systemContext, startedAt, start, usage, result));
			return result.reply;
		} catch (error) {
			if (error instanceof SyntheticUserBenchmarkProcessError) {
				calls.push({
					stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), message, systemContext,
					systemContextSha256: createHash("sha256").update(systemContext, "utf8").digest("hex"),
					startedAt, elapsedMs: performance.now() - start, usage, rawOutput: "", status: "failed",
					error: "model_call_failed", processDiagnostics: error.diagnostics,
				});
			}
			throw error;
		}
	};
}

function modelCall(
	stage: SyntheticUserPhase23ModelCall["stage"],
	scenarioId: string,
	traceId: string | undefined,
	message: string,
	systemContext: string,
	startedAt: string,
	start: number,
	usage: readonly ModelUsage[],
	result: SyntheticUserBenchmarkRuntimeResult,
): SyntheticUserPhase23ModelCall {
	return {
		stage, scenarioId, ...(traceId === undefined ? {} : { traceId }), message, systemContext,
		systemContextSha256: createHash("sha256").update(systemContext, "utf8").digest("hex"),
		startedAt, elapsedMs: performance.now() - start, usage, rawOutput: result.reply, status: "completed",
		toolTelemetry: result.toolTelemetry, toolHallucination: detectToolHallucination(result.reply),
		processDiagnostics: result.processDiagnostics,
	};
}

function pairGateTemplate(): ProfileRerunGateResults {
	return {
		profileRoute009Only: false,
		exactlyTwoWorkflows: false,
		workflowStagesOnly: false,
		noTestSplitAccess: true,
		fixtureSeededOnce: false,
		initialIndexVersionIsOne: false,
		storeSnapshotStableBetweenWorkflows: false,
		r0UsesL0WithoutMemory: false,
		r1UsesProfileOnlyL1: false,
		matchingRequestPromptScopeAndTaskKind: false,
		matchingBudgetPolicyAndNonMemoryBlocks: false,
		nonMemoryHashesMatch: false,
		memoryHashesDiffer: false,
		fullPacketHashesDiffer: false,
		noGlobalOrForeignMemory: false,
		noToolExecutionOrPseudoToolText: false,
		usageAndProcessTraceCorrelated: false,
		diagnosticsAreRedacted: false,
	};
}

function failedPair(
	preflight: ProfileRerunPreflight,
	progress: PairProgress,
	calls: readonly SyntheticUserPhase23ModelCall[],
	error: unknown,
): ProfileRerunPairResult {
	const gates = {
		...(progress.gates ?? pairGateTemplate()),
		exactlyTwoWorkflows: false,
		r1UsesProfileOnlyL1: false,
		matchingBudgetPolicyAndNonMemoryBlocks: false,
		nonMemoryHashesMatch: false,
		memoryHashesDiffer: false,
		fullPacketHashesDiffer: false,
		usageAndProcessTraceCorrelated: false,
	};
	const initialStore = progress.initialStore;
	const afterR0 = progress.afterR0 ?? initialStore;
	const beforeR1 = progress.beforeR1;
	const hashes: ProfileRerunPairResult["hashes"] = {};
	for (const workflow of progress.workflows) {
		if (workflow.contextPacketSnapshot === undefined) continue;
		if (workflow.group === "R0") hashes.R0 = recomputeHashes(preflight, workflow);
		else if (workflow.group === "R1") hashes.R1 = recomputeHashes(preflight, workflow);
	}
	progress.failureReason = error instanceof SyntheticUserBenchmarkProcessError
		? "pi_model_process_failed"
		: "workflow_execution_failed";
	return {
		status: "completed_gate_failed",
		workflowCount: progress.workflows.length,
		realModelCallCount: calls.length,
		fakeRuntimeCallCount: 0,
		testSplitAccessed: false,
		fixture: {
			memoryId: preflight.scenario.goldProfile.memoryId,
			ownerProjectId: preflight.scenario.runtimeProjectId,
			indexVersionAfterSeed: initialStore?.indexVersion ?? 0,
			storeSnapshotHashBeforeR0: initialStore?.hash ?? "unavailable_before_fixture_seed",
			storeSnapshotHashAfterR0: afterR0?.hash ?? "unavailable_before_r0_completed",
			storeSnapshotHashBeforeR1: beforeR1?.hash ?? null,
			storeSnapshotHashAfterR1: null,
			writesBetweenR0AndR1: beforeR1 === undefined || afterR0 === undefined ? null :
				beforeR1.indexVersion === afterR0.indexVersion && beforeR1.hash === afterR0.hash ? 0 : null,
		},
		hashes,
		gates, workflows: progress.workflows, modelCalls: calls,
		toolProtocol: summarizeToolProtocol(calls), pureNoToolModeProven: false,
		failureReason: progress.failureReason,
	};
}

async function reserveOutputFiles(
	paths: Record<ProfileRerunResultFile, string>,
	runId: string,
	authorizedAt: string,
): Promise<readonly ReservedArtifact[]> {
	const initialContents: Record<ProfileRerunResultFile, string> = {
		[PROFILE_RERUN_RESULT_FILES[0]]: `${JSON.stringify({ phase: "2.3.2.3", runId, status: "running", authorizedAt }, null, 2)}\n`,
		[PROFILE_RERUN_RESULT_FILES[1]]: `${JSON.stringify({ phase: "2.3.2.3", runId, status: "running" }, null, 2)}\n`,
		[PROFILE_RERUN_RESULT_FILES[2]]: `# Phase 2.3.2.3 Qwen Profile R0/R1 Re-run\n\nStatus: running\nRun ID: ${runId}\n`,
	};
	const created: ReservedArtifact[] = [];
	try {
		for (const name of PROFILE_RERUN_RESULT_FILES) {
			const path = paths[name];
			const handle = await open(path, "wx");
			created.push({ name, path, handle });
			await handle.writeFile(initialContents[name], "utf8");
		}
		return created;
	} catch (error) {
		for (const artifact of created) await artifact.handle.close();
		for (const artifact of created) await unlink(artifact.path);
		throw error;
	}
}

async function finalizeOutputFiles(
	artifacts: readonly ReservedArtifact[],
	manifest: Record<string, unknown>,
	results: Record<string, unknown>,
	report: string,
): Promise<void> {
	const contents: Record<ProfileRerunResultFile, string> = {
		[PROFILE_RERUN_RESULT_FILES[0]]: `${JSON.stringify(manifest, null, 2)}\n`,
		[PROFILE_RERUN_RESULT_FILES[1]]: `${JSON.stringify(results, null, 2)}\n`,
		[PROFILE_RERUN_RESULT_FILES[2]]: report,
	};
	for (const artifact of artifacts) {
		await artifact.handle.truncate(0);
		await artifact.handle.write(contents[artifact.name], 0, "utf8");
		await artifact.handle.sync();
		await artifact.handle.close();
	}
}

function createRunManifest(
	preflight: ProfileRerunPreflight,
	authorization: ProfileRerunAuthorization,
	runId: string,
	pair: ProfileRerunPairResult,
	codeSha256: Record<string, string>,
	git: ProfileRerunPreflight["git"],
): Record<string, unknown> {
	return {
		phase: "2.3.2.3",
		runId,
		experimentStatus: pair.status,
		authorization: { source: authorization.kind, authorizedAt: authorization.authorizedAt },
		rubricStatus: "pending_human_review",
		finalScoresAllowed: false,
		fullValidation: false,
		testSplitAccessed: false,
		model: preflight.model,
		experiment: {
			scenarioId: preflight.scenario.scenarioId,
			taskFamilyId: preflight.scenario.taskFamilyId,
			personaId: preflight.scenario.personaId,
			runtimeProjectId: preflight.scenario.runtimeProjectId,
			taskKind: preflight.scenario.task.taskKind,
			requestSha256: pair.workflows[0]?.treatment?.requestSha256,
			workflowGroups: pair.workflows.map(({ group }) => group),
			workflowCount: pair.workflowCount,
			adapter: preflight.adapter,
			basePrompt: preflight.basePrompt,
		},
		fixture: pair.fixture,
		gates: pair.gates,
		inputs: { addendumSha256: preflight.addendumSha256, schemaSha256: preflight.schemaSha256, rubrics: preflight.inputSha256 },
		codeSha256,
		git,
	};
}

function renderRunReport(
	preflight: ProfileRerunPreflight,
	runId: string,
	authorization: ProfileRerunAuthorization,
	pair: ProfileRerunPairResult,
	codeSha256: Record<string, string>,
	git: ProfileRerunPreflight["git"],
): string {
	const r0 = pair.workflows.find(({ group }) => group === "R0");
	const r1 = pair.workflows.find(({ group }) => group === "R1");
	const hashes = (workflow: AddendumWorkflowRecord | undefined): ContextPacketHashes | undefined =>
		workflow === undefined ? undefined : recomputeHashes(preflight, workflow);
	const r0Hashes = hashes(r0);
	const r1Hashes = hashes(r1);
	return [
		"# Phase 2.3.2.3 Qwen Profile R0/R1 Re-run",
		"",
		`- Status: ${pair.status}.`,
		`- Run ID: \`${runId}\`.`,
		"- This is an exploratory Qwen Endpoint real-model diagnostic, not a local inference test.",
		"- No Connectivity, Memory Capture, Claim Support Review, full Validation, Test Split, or Test Gold access.",
		`- Authorization recorded: ${authorization.kind} at ${authorization.authorizedAt}.`,
		`- Rubric status: pending_human_review; finalScoresAllowed=false.`,
		"",
		"## Model and Frozen Inputs",
		"",
		`- Model: ${preflight.model.provider}/${preflight.model.model}, ${preflight.model.api}, ${preflight.model.endpointHost}, Pi ${preflight.model.piRuntimeVersion}.`,
		`- Context window: ${preflight.model.contextWindow}; reasoning: ${preflight.model.reasoning}; temperature/seed/max output: ${preflight.model.temperature}/${preflight.model.seed}/${preflight.model.maxOutputTokens}.`,
		`- Scenario: ${preflight.scenario.scenarioId}; Persona: ${preflight.scenario.personaId}; Scope: ${preflight.scenario.runtimeProjectId}; Task Kind: ${preflight.scenario.task.taskKind}.`,
		`- Request: ${preflight.scenario.task.message}`,
		`- Addendum SHA-256: \`${preflight.addendumSha256}\`; Rubric Schema SHA-256: \`${preflight.schemaSha256}\`.`,
		`- Adapter: ${preflight.adapter.version}; config hash: \`${preflight.adapter.configurationHash}\`.`,
		`- Base Prompt: ${preflight.basePrompt.version}; SHA-256: \`${preflight.basePrompt.sha256}\`.`,
		"",
		"## Pair Gates",
		"",
		"| Gate | Result |",
		"| --- | --- |",
		...Object.entries(pair.gates).map(([gate, passed]) =>
			`| ${gate} | ${passed === null ? "not applicable" : passed ? "passed" : "failed"} |`),
		`| pureNoToolModeProven | ${pair.pureNoToolModeProven} |`,
		"",
		"## Hashes",
		"",
		"| Hash | R0 | R1 | Expected |",
		"| --- | --- | --- | --- |",
		`| Base Prompt | \`${r0Hashes?.basePromptHash ?? "unavailable"}\` | \`${r1Hashes?.basePromptHash ?? "unavailable"}\` | same |`,
		`| Non-memory Context | \`${r0Hashes?.nonMemoryContextHash ?? "unavailable"}\` | \`${r1Hashes?.nonMemoryContextHash ?? "unavailable"}\` | same |`,
		`| Memory Context | \`${r0Hashes?.memoryContextHash ?? "unavailable"}\` | \`${r1Hashes?.memoryContextHash ?? "unavailable"}\` | different |`,
		`| Full Context Packet | \`${r0Hashes?.contextPacketHash ?? "unavailable"}\` | \`${r1Hashes?.contextPacketHash ?? "unavailable"}\` | different |`,
		`| Memory Index Version | ${r0?.contextPacketSnapshot?.packet.memoryIndexVersion ?? "unavailable"} | ${r1?.contextPacketSnapshot?.packet.memoryIndexVersion ?? "unavailable"} | same |`,
		`| Store Snapshot | \`${pair.fixture.storeSnapshotHashBeforeR0}\` | \`${pair.fixture.storeSnapshotHashBeforeR1 ?? "unavailable"}\` | same before each workflow |`,
		"",
		"## Memory, Usage, and Tool Telemetry",
		"",
		`- Fixture: ${pair.fixture.memoryId}, owner project ${pair.fixture.ownerProjectId}; index version after seed ${pair.fixture.indexVersionAfterSeed}.`,
		`- Store writes between R0/R1: ${pair.fixture.writesBetweenR0AndR1 ?? "unavailable"}.`,
		`- Workflow model calls: ${pair.realModelCallCount}; Usage events: ${pair.modelCalls.reduce((count, call) => count + call.usage.length, 0)}; total tokens: ${pair.modelCalls.flatMap(({ usage }) => usage).reduce((count, usage) => count + usage.tokens, 0)}.`,
		`- Cost: ${providerCost(pair.modelCalls)}; per-workflow latency: ${pair.workflows.map(({ group, elapsedMs }) => `${group} ${elapsedMs.toFixed(2)} ms`).join(", ") || "unavailable"}.`,
		`- Tool protocol summary: ${JSON.stringify(pair.toolProtocol)}.`,
		"",
		"## Raw Workflow Results",
		"",
		...pair.workflows.flatMap((workflow) => [
			`### ${workflow.group}`,
			"",
			`- Workflow status: ${workflow.status}; Session ID: \`${workflow.sessionId}\`; Trace ID: \`${workflow.traceId}\`.`,
			`- Baseline/effective route: ${workflow.scopeTelemetry.baselineRoute.level}/${workflow.scopeTelemetry.effectiveRoute.level}.`,
			`- Retrieved Memory IDs: ${workflow.scopeTelemetry.retrievedMemoryIds.join(", ") || "none"}.`,
			`- Injected Memory IDs: ${workflow.scopeTelemetry.injectedMemoryIds.join(", ") || "none"}.`,
			`- Packet blocks: ${workflow.contextPacketSnapshot?.packet.blocks.map(({ kind }) => kind).join(", ") ?? "unavailable"}.`,
			"",
			"#### Original Reply",
			"",
			workflow.reply,
			"",
			"#### Complete Context Packet Snapshot",
			"",
			"```json",
			JSON.stringify(workflow.contextPacketSnapshot ?? null, null, 2),
			"```",
			"",
		]),
		"## Source and Git Fingerprints",
		"",
		...Object.entries(codeSha256).map(([path, hash]) => `- \`${path}\`: \`${hash}\``),
		`- Git branch: ${git.branch}; HEAD: \`${git.head}\`.`,
		"- Git status captured at run completion:",
		"",
		"```text",
		git.status || "(clean)",
		"```",
		"",
		pair.failureReason === undefined ? "No stop condition was triggered." : `Stopped after: ${pair.failureReason}. No automatic retry was performed.`,
		"",
		"This single pair is an exploratory behavior and variable-control diagnostic. It does not establish statistical significance or a formal Gold score.",
		"",
	].join("\n");
}

function providerCost(calls: readonly SyntheticUserPhase23ModelCall[]): string {
	const events = calls.flatMap(({ usage }) => usage);
	const providerCosts = events.filter(({ costSource }) => costSource === "provider").map(({ costUsd }) => costUsd);
	if (providerCosts.length === 0 || providerCosts.some((cost) => cost === null)) return "unavailable";
	return `${providerCosts.reduce<number>((total, cost) => total + (cost ?? 0), 0).toFixed(8)} USD`;
}

async function currentCodeHashes(): Promise<Record<string, string>> {
	const sourceHashes = await verifyFrozenSourceHashes();
	const codeSha256 = { ...sourceHashes };
	for (const file of CODE_FILES) {
		codeSha256[`apps/personal-agent/src/${file}`] = hashBuffer(await readFile(new URL(`./${file}`, import.meta.url)));
	}
	for (const file of TEST_FILES) {
		codeSha256[`apps/personal-agent/test/${file}`] = hashBuffer(await readFile(new URL(`../test/${file}`, import.meta.url)));
	}
	return codeSha256;
}

async function pathIsAvailable(path: string): Promise<boolean> {
	try {
		await stat(path);
		return false;
	} catch (error) {
		if (errorCode(error) === "ENOENT") return true;
		throw error;
	}
}

function objectFromJson(source: string): Record<string, unknown> {
	const value: unknown = JSON.parse(source);
	return objectFromValue(value);
}

function objectFromValue(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("profile_rerun_configuration_invalid");
	}
	return value as Record<string, unknown>;
}

function requiredString(value: unknown, field: string): string {
	if (typeof value !== "string") throw new Error(`profile_rerun_configuration_field_invalid:${field}`);
	return value;
}

function requiredNumber(value: unknown, field: string): number {
	if (typeof value !== "number") throw new Error(`profile_rerun_configuration_field_invalid:${field}`);
	return value;
}

function requiredBoolean(value: unknown, field: string): boolean {
	if (typeof value !== "boolean") throw new Error(`profile_rerun_configuration_field_invalid:${field}`);
	return value;
}

function hashBuffer(value: Buffer): string {
	return createHash("sha256").update(value).digest("hex");
}

function gitSnapshot(): ProfileRerunPreflight["git"] {
	const root = fileURLToPath(new URL("../../../", import.meta.url));
	return {
		branch: execFileSync("git", ["branch", "--show-current"], { cwd: root, encoding: "utf8" }).trim(),
		head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
		status: execFileSync("git", ["status", "--short", "--untracked-files=all"], { cwd: root, encoding: "utf8" }).trimEnd(),
	};
}

function errorCode(error: unknown): string | undefined {
	return error !== null && typeof error === "object" && "code" in error && typeof error.code === "string"
		? error.code
		: undefined;
}
