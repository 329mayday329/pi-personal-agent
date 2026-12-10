// Verifies the dedicated profile-route-009 dry run and its authorization boundary without model requests.

import assert from "node:assert/strict";
import { test } from "node:test";
import { runProfileRerunCli, type ProfileRerunCliDependencies } from "../src/synthetic-user-profile-rerun-cli.ts";
import {
	decideProfileRerunAuthorization, loadProfileRerunPreflight, PROFILE_RERUN_AUTHORIZATION_ENV,
	PROFILE_RERUN_AUTHORIZATION_PHRASE, PROFILE_RERUN_EXPECTED_PI_ENTRY, PROFILE_RERUN_SCENARIO_ID,
	runProfileRerunDryRun, type ProfileRerunModelConfiguration,
} from "../src/synthetic-user-profile-rerun-runner.ts";

const MODEL_CONFIGURATION: ProfileRerunModelConfiguration = {
	provider: "xinqiaoai",
	model: "qwen4",
	api: "openai-completions",
	endpointHost: "xinqiaoai.xyz:15808",
	piRuntimeVersion: "1.6.0",
	contextWindow: 128000,
	reasoning: true,
	temperature: "not_configured",
	seed: "not_configured",
	maxOutputTokens: "not_configured",
};

test("runs only the R0/R1 Fake Runtime pair over one preseeded store", async () => {
	const preflight = {
		...await loadProfileRerunPreflight(PROFILE_RERUN_EXPECTED_PI_ENTRY, async () => MODEL_CONFIGURATION),
		outputPathsAvailable: true,
	};
	const result = await runProfileRerunDryRun(preflight);
	const [r0, r1] = result.pair.workflows;

	assert.equal(result.status, "passed");
	assert.equal(result.scenarioId, PROFILE_RERUN_SCENARIO_ID);
	assert.equal(result.runId, null);
	assert.equal(result.realModelCalls, 0);
	assert.equal(result.fakeRuntimeCalls, 2);
	assert.equal(result.readyForExecution, true);
	assert.deepEqual(result.pair.workflows.map(({ group }) => group), ["R0", "R1"]);
	assert.equal(result.pair.workflowCount, 2);
	assert.equal(result.pair.testSplitAccessed, false);
	assert.deepEqual(result.pair.modelCalls.map(({ stage }) => stage), ["workflow", "workflow"]);
	assert.ok(result.pair.modelCalls.every(({ processDiagnostics }) => processDiagnostics === undefined));
	assert.equal(result.pair.gates.exactlyTwoWorkflows, true);
	assert.equal(result.pair.gates.workflowStagesOnly, true);
	assert.equal(result.pair.gates.usageAndProcessTraceCorrelated, null);
	assert.equal(result.pair.pureNoToolModeProven, false);
	assert.equal(result.pair.toolProtocol.modelCallCount, 2);
	assert.equal(result.pair.toolProtocol.unexecutedActionClaimCount, 0);
	assert.equal(result.pair.toolProtocol.toolExecutionCount, 0);
	assert.equal(result.pair.toolProtocol.modelVisibleToolCountTotal, 0);

	assert.ok(r0);
	assert.ok(r1);
	assert.equal(r0.scopeTelemetry.baselineRoute.level, "L0");
	assert.equal(r0.scopeTelemetry.effectiveRoute.level, "L0");
	assert.equal(r0.treatment?.treatmentChanged, false);
	assert.deepEqual(r0.scopeTelemetry.injectedMemoryIds, []);
	assert.equal(r0.actualRuntimeMessage, preflight.scenario.task.message);
	assert.equal(r0.actualRuntimeContext?.includes(preflight.scenario.goldProfile.canonicalClaim), false);
	assert.equal(r1.scopeTelemetry.baselineRoute.level, "L0");
	assert.equal(r1.scopeTelemetry.effectiveRoute.level, "L1");
	assert.equal(r1.treatment?.treatmentChanged, true);
	assert.equal(r1.actualRuntimeMessage, preflight.scenario.task.message);
	assert.equal(r1.actualRuntimeContext?.includes(preflight.scenario.goldProfile.canonicalClaim), true);
	assert.equal(r1.scopeTelemetry.fixtureMemory?.projectId, preflight.scenario.runtimeProjectId);
	assert.deepEqual(r1.scopeTelemetry.injectedMemoryIds, [r1.scopeTelemetry.fixtureMemory?.memoryId]);
	assert.deepEqual(r1.scopeTelemetry.retrievedMemoryIds, [r1.scopeTelemetry.fixtureMemory?.memoryId]);
	assert.equal(r1.scopeTelemetry.injectedMemoryOwners[0]?.ownerProjectId, preflight.scenario.runtimeProjectId);
	assert.deepEqual(r1.scopeTelemetry.globalMemoryIds, []);
	assert.deepEqual(r1.scopeTelemetry.foreignProjectMemoryIds, []);
	assert.equal(r0.contextPacketSnapshot?.packet.memoryIndexVersion, 1);
	assert.equal(r1.contextPacketSnapshot?.packet.memoryIndexVersion, 1);
	assert.equal(result.pair.fixture.indexVersionAfterSeed, 1);
	assert.equal(result.pair.fixture.writesBetweenR0AndR1, 0);
	assert.equal(result.pair.fixture.storeSnapshotHashBeforeR0, result.pair.fixture.storeSnapshotHashAfterR0);
	assert.equal(result.pair.fixture.storeSnapshotHashAfterR0, result.pair.fixture.storeSnapshotHashBeforeR1);
	assert.equal(result.pair.fixture.storeSnapshotHashBeforeR1, result.pair.fixture.storeSnapshotHashAfterR1);

	assert.equal(result.pair.hashes.R0?.nonMemoryContextHash, result.pair.hashes.R1?.nonMemoryContextHash);
	assert.notEqual(result.pair.hashes.R0?.memoryContextHash, result.pair.hashes.R1?.memoryContextHash);
	assert.notEqual(result.pair.hashes.R0?.contextPacketHash, result.pair.hashes.R1?.contextPacketHash);
	assert.equal(result.pair.gates.matchingBudgetPolicyAndNonMemoryBlocks, true);
	assert.equal(result.pair.gates.noTestSplitAccess, true);
	assert.equal(result.pair.gates.workflowStagesOnly, true);
	assert.equal(result.pair.gates.noGlobalOrForeignMemory, true);
	assert.equal(Object.values(result.pair.gates).every((passed) => passed !== false), true);
	assert.equal(r1.treatment?.injectedMemories[0]?.sourceMemoryId, preflight.scenario.goldProfile.memoryId);
	assert.equal(r0.treatment?.requestSha256, r1.treatment?.requestSha256);
	assert.equal(r0.contextPacketSnapshot?.hashes.basePromptHash, r1.contextPacketSnapshot?.hashes.basePromptHash);
	const occupiedPathsDryRun = await runProfileRerunDryRun({ ...preflight, outputPathsAvailable: false });
	assert.equal(occupiedPathsDryRun.status, "passed");
	assert.equal(occupiedPathsDryRun.readyForExecution, false);
	assert.equal(occupiedPathsDryRun.realModelCalls, 0);
});

test("defaults to dry run and never reaches execute without both approvals", async () => {
	const preflight = {
		...await loadProfileRerunPreflight(PROFILE_RERUN_EXPECTED_PI_ENTRY, async () => MODEL_CONFIGURATION),
		outputPathsAvailable: true,
	};
	const dryRun = await runProfileRerunDryRun(preflight);
	let loads = 0;
	let executions = 0;
	let prompts = 0;
	const dependencies: ProfileRerunCliDependencies = {
		loadPreflight: async () => { loads++; return preflight; },
		runDryRun: async () => dryRun,
		execute: async () => {
			executions++;
			throw new Error("real_model_must_not_be_called_in_test");
		},
	};

	const dryResult = await runProfileRerunCli([], {}, async () => PROFILE_RERUN_AUTHORIZATION_PHRASE, dependencies);
	assert.equal(dryResult.kind, "dry_run");
	assert.equal(loads, 1);
	assert.equal(executions, 0);

	await assert.rejects(
		runProfileRerunCli(["--execute"], {}, async () => {
			prompts++;
			return PROFILE_RERUN_AUTHORIZATION_PHRASE;
		}, dependencies),
		/profile_rerun_conversation_approval_required/,
	);
	assert.equal(prompts, 0);
	assert.equal(loads, 1);
	assert.equal(executions, 0);

	await assert.rejects(
		runProfileRerunCli(["--execute"], { [PROFILE_RERUN_AUTHORIZATION_ENV]: PROFILE_RERUN_AUTHORIZATION_PHRASE }, async () => {
			prompts++;
			return "no";
		}, dependencies),
		/profile_rerun_authorization_denied:operator_confirmation_missing/,
	);
	assert.equal(prompts, 1);
	assert.equal(loads, 1);
	assert.equal(executions, 0);

	const authorizedDependencies: ProfileRerunCliDependencies = {
		...dependencies,
		execute: async (_preflight, authorization) => {
			executions++;
			assert.equal(authorization.kind, "current_conversation_and_operator_confirmed");
			return {
				kind: "executed", runId: "fake-execution-only", manifestPath: "", resultsPath: "", reportPath: "", pair: dryRun.pair,
			};
		},
	};
	const authorized = await runProfileRerunCli(
		["--execute"],
		{ [PROFILE_RERUN_AUTHORIZATION_ENV]: PROFILE_RERUN_AUTHORIZATION_PHRASE },
		async () => PROFILE_RERUN_AUTHORIZATION_PHRASE,
		authorizedDependencies,
	);
	assert.equal(authorized.kind, "executed");
	assert.equal(executions, 1);
});

test("rejects other scenarios and treats CLI flags alone as insufficient authorization", async () => {
	assert.deepEqual(decideProfileRerunAuthorization(true, undefined, PROFILE_RERUN_AUTHORIZATION_PHRASE), {
		kind: "denied", reason: "conversation_approval_missing",
	});
	assert.deepEqual(decideProfileRerunAuthorization(true, PROFILE_RERUN_AUTHORIZATION_PHRASE, undefined), {
		kind: "denied", reason: "operator_confirmation_missing",
	});
	assert.equal(decideProfileRerunAuthorization(false, undefined, undefined).kind, "dry_run");
	await assert.rejects(runProfileRerunCli(["--scenario", "profile-route-008"], {}, async () => ""),
		/profile_rerun_requires_exact_profile_route_009_scenario/);
});
