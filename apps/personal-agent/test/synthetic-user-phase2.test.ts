// Verifies the Phase 2 fake-runtime adapter, component persistence, Workflow routing, and context budget probes.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runSyntheticUserPhase2 } from "../src/synthetic-user-phase2-runner.ts";

const appDirectory = join(dirname(fileURLToPath(import.meta.url)), "..");
const suitePath = join(appDirectory, "benchmarks/synthetic-user/synthetic-user-suite.v1.json");

test("runs component and createWorkflow paths with deterministic fake runtimes only", async (context) => {
	const outputDirectory = await mkdtemp(join(tmpdir(), "pi-synthetic-user-phase2-test-"));
	context.after(() => rm(outputDirectory, { recursive: true, force: true }));
	const results = await runSyntheticUserPhase2(suitePath, outputDirectory);

	assert.equal(results.runtime.kind, "deterministic_fake");
	assert.equal(results.runtime.providerCallCount, 0);
	assert.equal(results.runtime.modelUsageEventCount, 0);
	assert.equal(results.runtime.modelTokenUsage, "not_applicable");
	assert.equal(results.runtime.modelCost, "not_applicable");
	assert.equal(results.componentMemory.observations.filter(({ status }) => status === "executed").length, 45);
	assert.equal(results.componentMemory.observations.filter(({ status }) => status === "not_run").length, 5);
	assert.deepEqual(results.componentMemory.proceduralPromotion, { numerator: 5, denominator: 5, value: 1 });
	assert.deepEqual(results.componentMemory.goldMemoryRecall, { numerator: 55, denominator: 55, value: 1 });
	assert.deepEqual(results.componentMemory.quoteValidity, { numerator: 55, denominator: 55, value: 1 });
	assert.equal(results.componentMemory.mustNotStore.fixtureNegativeItems, 50);
	assert.equal(results.componentMemory.mustNotStore.rawEntriesCreated, 0);
	assert.equal(results.componentMemory.mustNotStore.candidatesCreated, 0);
	assert.equal(results.componentMemory.mustNotStore.persistedAfterReview, 0);
	assert.equal(results.componentMemory.approvalRejectionProbePassed, true);
	assert.deepEqual(results.componentMemory.pipelineInvariantProbe, {
		invalidCandidatesStored: 0,
		maxProposalsStoredForOneRun: 3,
		untrustedInstructionCandidatesStored: 0,
	});
	assert.deepEqual(results.componentMemory.syntheticConflictProbe, {
		pendingConflictDetected: true,
		approvedConflictDetected: true,
		replacementActive: true,
	});
	assert.equal(results.componentMemory.conflictCasesDetected, 0);
	assert.equal(results.componentMemory.versionedUpdatesApplied, 5);
	assert.equal(results.componentMemory.expiryProbe.pruned, 1);
	assert.deepEqual(results.componentMemory.durabilityProbe, {
		firstAttemptStatus: "queued",
		firstAttemptCount: 1,
		retriedStatus: "completed",
		retriedAttemptCount: 2,
		duplicateTraceRuntimeCalls: 0,
		restoredApprovedMemory: true,
		rawEntryCountAfterRestart: 1,
	});

	assert.equal(results.workflowIntegration.executedTaskCount, 46);
	assert.equal(results.workflowIntegration.notRunTaskCount, 5);
	assert.equal(results.workflowIntegration.personaIsolation.personasInSharedDatabase, 5);
	assert.equal(results.workflowIntegration.personaLeakageCount, 0);
	assert.equal(results.workflowIntegration.personaIsolation.leakedMemoryReferences, 0);
	assert.deepEqual(results.workflowIntegration.expectedMemoryMissesByLevel, { L0: 15, L1: 5 });
	assert.equal(results.workflowIntegration.personaIsolation.separateDatabaseRepeat.retrievalLevelMatched, true);
	assert.equal(results.workflowIntegration.personaIsolation.separateDatabaseRepeat.selectedMemoryIdsMatched, true);
	assert.notEqual(results.workflowIntegration.personaIsolation.separateDatabaseRepeat.sharedMemoryIndexVersion,
		results.workflowIntegration.personaIsolation.separateDatabaseRepeat.separateMemoryIndexVersion);
	assert.equal(results.workflowIntegration.answerQuality, "not_applicable_fake_runtime_response_is_gold_derived");
	const l0 = results.workflowIntegration.observations.find(({ scenarioId }) => scenarioId === "workflow-l0-ordinary-conversation");
	assert.equal(l0?.retrievalLevel, "L0");
	assert.equal(l0?.outcome, "completed");
	assert.ok(l0?.context?.contextHash);
	assert.ok(results.workflowIntegration.observations.some(({ status, context }) => status === "executed" &&
		context?.actualRuntimeMessage !== undefined && context.actualRuntimeContext.length > 0));
	assert.equal(results.contextBudget.softCompression.level, "soft");
	assert.equal(results.contextBudget.hardCompression.level, "hard");
	assert.equal(results.contextBudget.softCompression.requiredBlocksRetained, true);
	assert.equal(results.contextBudget.hardCompression.requiredBlocksRetained, true);
	assert.equal(results.contextBudget.tightBudget.requiredBlocksRetained, true);

	const json = JSON.parse(await readFile(join(outputDirectory, "phase2-fake-runtime-results.json"), "utf8")) as typeof results;
	assert.equal(json.suiteSha256, results.suiteSha256);
	const report = await readFile(join(outputDirectory, "PHASE2_REPORT.md"), "utf8");
	assert.match(report, /Fake Runtime/);
	assert.match(report, /not_applicable/);
});
