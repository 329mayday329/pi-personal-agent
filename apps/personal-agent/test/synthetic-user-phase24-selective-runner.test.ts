// Verifies selective Train reuse, hard call budgets, and checkpoint recovery without a real model.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	loadPhase24SelectivePlan, PHASE24_CALL_BUDGET, type Phase24SelectiveReusePlan, type Phase24Stage,
} from "../src/synthetic-user-phase24-selective-plan.ts";
import {
	executePhase24SelectiveRun, phase24DryRun, Phase24CallBudget, type Phase24Runtime,
} from "../src/synthetic-user-phase24-selective-runner.ts";

const loaded = loadPhase24SelectivePlan();

async function withOutputDirectory(run: (directory: string) => Promise<void>): Promise<void> {
	const directory = await mkdtemp(join(tmpdir(), "phase24-selective-"));
	try {
		await run(directory);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

function outputFor(stage: Phase24Stage, jobId: string, message: string): string {
	if (stage === "capture") {
		const input = JSON.parse(message) as { sources: { text: string; kind: string }[] };
		const source = input.sources[0];
		assert.ok(source);
		const quote = source.text.slice(0, 40);
		return JSON.stringify(Array.from({ length: 3 }, (_, index) => ({
			kind: "profile", title: `偏好 ${index}`, content: `候选内容 ${index}`, sourceIndex: 0, quote,
		})));
	}
	if (stage === "claim-review") {
		return jobId.endsWith(":step-0")
			? JSON.stringify({ status: "partially_supported", narrowedClaim: "经来源支持的候选偏好" })
			: JSON.stringify({ status: "supported" });
	}
	return "Fake Runtime 完成。";
}

function makeRuntime(options: {
	response?: (stage: Phase24Stage, jobId: string, message: string) => string;
	fail?: (stage: Phase24Stage, jobId: string) => boolean;
} = {}): { runtime: Phase24Runtime; calls: { stage: Phase24Stage; jobId: string }[] } {
	const calls: { stage: Phase24Stage; jobId: string }[] = [];
	return {
		calls,
		runtime: async ({ stage, jobId, message }) => {
			calls.push({ stage, jobId });
			if (options.fail?.(stage, jobId) === true) throw new Error("fake_runtime_failure");
			return {
				reply: options.response?.(stage, jobId, message) ?? outputFor(stage, jobId, message),
				usage: [{ tokens: 10, inputTokens: 6, outputTokens: 4, costUsd: null, costSource: "unavailable" }],
			};
		},
	};
}

async function execute(options: {
	directory: string;
	runtime: Phase24Runtime;
	selectedScenarioIds: readonly string[];
	selectedStages: readonly Phase24Stage[];
	plan?: Phase24SelectiveReusePlan;
	resumeCheckpointPath?: string;
}) {
	const loadedPlan = await loaded;
	const plan = options.plan ?? loadedPlan.plan;
	return executePhase24SelectiveRun({
		plan, suite: loadedPlan.suite, historyCaptures: loadedPlan.history.captureScenarios, historyModelCalls: loadedPlan.history.modelCalls,
		outputDirectory: options.directory, runtime: options.runtime, modelConfiguration: plan.modelConfiguration,
		selectedScenarioIds: options.selectedScenarioIds, selectedStages: options.selectedStages,
		...(options.resumeCheckpointPath === undefined ? {} : { resumeCheckpointPath: options.resumeCheckpointPath }),
	});
}

test("builds a Train-only reuse matrix and blocks the complete run at the actual call budget", async () => {
	const { plan } = await loaded;
	const dryRun = phase24DryRun(plan);
	assert.equal(plan.train.scenarioCount, 30);
	assert.equal(plan.train.supportedScenarioCount, 27);
	assert.deepEqual(plan.train.unsupportedScenarioIds, ["scenario-008", "scenario-017", "scenario-026"]);
	assert.equal(plan.train.sha256, "366fa48c73ef282118fefcefd07223b68fbfb5c0a34b6bece0ba6428d1ad0662");
	assert.equal(plan.train.goldFactCount, 39);
	assert.equal(plan.train.goldMemoryCount, 36);
	assert.equal(plan.train.mustNotStoreCount, 36);
	assert.equal(plan.train.evidenceQuoteCount, 81);
	assert.equal(plan.counts.reusableCaptureRecords, 80);
	assert.equal(plan.counts.rerunCaptureRecords, 4);
	assert.equal(plan.counts.sourceRunModelCallCount, 283);
	assert.equal(plan.counts.supportedSourceModelCallCount, 261);
	assert.equal(plan.counts.historicalCaptureCallCount, 86);
	assert.equal(plan.counts.unlinkedHistoricalCaptureCalls, 2);
	assert.equal(plan.counts.reusableClaimReviewInvocations, 85);
	assert.equal(plan.counts.nonReusableHistoricalClaimReviewInvocations, 9);
	assert.deepEqual(plan.counts.rerunWorkflows, { M0: 9, M1: 11, M2: 9 });
	assert.equal(plan.counts.reusableModelCalls, 217);
	assert.equal(plan.counts.knownNewCalls, 33);
	assert.deepEqual(plan.counts.conditionalNewCallRange, { minimum: 33, maximum: 45 });
	const routerChanged = plan.scenarios.find(({ scenarioId }) => scenarioId === "scenario-001");
	assert.ok(routerChanged);
	assert.ok(routerChanged.capture.every(({ decision }) => decision.kind === "reuse"));
	assert.equal(routerChanged.claimReview.kind, "reuse");
	assert.deepEqual(routerChanged.workflows.map(({ M0, M1, M2 }) => [M0.kind, M1.kind, M2.kind]), [["rerun", "rerun", "rerun"]]);
	assert.equal(dryRun.status, "blocked");
	assert.equal(dryRun.modelRequests, 0);
	assert.equal(dryRun.selectedCalls.totalMaximum, 45);
	assert.equal(dryRun.selectedCalls.claimReviewMaximum, 12);
	assert.ok(dryRun.notReadFiles.some((path) => path.includes("validation")));
	assert.ok(dryRun.notReadFiles.some((path) => path.includes("test")));
	assert.ok(dryRun.notReadFiles.some((path) => path.includes("profile-routing-addendum")));
});

test("enforces each stage limit and the aggregate request ceiling at reservation time", () => {
	const budget = new Phase24CallBudget();
	for (const [stage, count] of Object.entries({ capture: 2, "claim-review": 12, "workflow-m0": 9, "workflow-m1": 11, "workflow-m2": 9 }) as [Phase24Stage, number][]) {
		for (let index = 0; index < count; index++) budget.reserve(stage, `${stage}:${index}`);
		assert.throws(() => budget.reserve(stage, `${stage}:overflow`), /blocked_call_budget_exhausted/);
	}
	assert.deepEqual(budget.snapshot(), {
		total: PHASE24_CALL_BUDGET.total,
		byStage: { capture: 2, "claim-review": 12, "workflow-m0": 9, "workflow-m1": 11, "workflow-m2": 9 },
		hardLimit: 43,
	});
});

test("refuses the complete Train selection before a provider call when its planned budget exceeds hard limits", async () => {
	const { plan, suite, history } = await loaded;
	const fake = makeRuntime();
	await assert.rejects(executePhase24SelectiveRun({
		plan, suite, historyCaptures: history.captureScenarios, historyModelCalls: history.modelCalls,
		outputDirectory: join(tmpdir(), "phase24-full-plan-must-block"), runtime: fake.runtime,
		modelConfiguration: plan.modelConfiguration,
	}), /phase24_selected_call_budget_exceeded/);
	assert.equal(fake.calls.length, 0);
});

test("runs only the selected Scenario and M0 stage, with no memory injection", async () => {
	await withOutputDirectory(async (directory) => {
		const fake = makeRuntime();
		const result = await execute({ directory, runtime: fake.runtime, selectedScenarioIds: ["scenario-001"], selectedStages: ["workflow-m0"] });
		assert.equal(fake.calls.length, 1);
		assert.deepEqual(fake.calls.map(({ stage }) => stage), ["workflow-m0"]);
	assert.deepEqual(result.workflows.map(({ scenarioId }) => scenarioId), ["scenario-001"]);
		assert.equal(result.workflows[0]?.treatment?.injectedMemoryIds.length, 0);
		assert.equal(result.workflows[0]?.treatment?.promptAudit.goldMemoryIdsVisible.length, 0);
		assert.equal(result.workflows[0]?.treatment?.promptAudit.extractedMemoryIdsVisible.length, 0);
	});
});

test("uses the current Fake Runtime path for the nine rerun M0 and M2 jobs", async () => {
	const { plan } = await loaded;
	const m0Scenarios = plan.scenarios.filter(({ workflows }) => workflows.some(({ M0 }) => M0.kind === "rerun")).map(({ scenarioId }) => scenarioId);
	const m2Scenarios = plan.scenarios.filter(({ workflows }) => workflows.some(({ M2 }) => M2.kind === "rerun")).map(({ scenarioId }) => scenarioId);
	await withOutputDirectory(async (directory) => {
		const m0 = makeRuntime();
		const result = await execute({ directory, runtime: m0.runtime, selectedScenarioIds: m0Scenarios, selectedStages: ["workflow-m0"] });
		assert.equal(m0.calls.length, 9);
		assert.ok(result.workflows.every(({ group }) => group === "M0"));
	});
	await withOutputDirectory(async (directory) => {
		const m2 = makeRuntime();
		const result = await execute({ directory, runtime: m2.runtime, selectedScenarioIds: m2Scenarios, selectedStages: ["workflow-m2"] });
		assert.equal(m2.calls.length, 9);
		assert.ok(result.workflows.every(({ group }) => group === "M2"));
	});
});

test("enforces the eleven-call M1 cap at the Fake Runtime boundary", async () => {
	const { plan } = await loaded;
	const captureCompatibleFixture: Phase24SelectiveReusePlan = {
		...plan,
		scenarios: plan.scenarios.map((row) => ({
			...row,
			capture: row.capture.map((capture) => capture.decision.kind === "rerun"
				? { ...capture, decision: { kind: "reuse", reason: "Fake Runtime budget fixture" } }
				: capture),
		})),
	};
	const scenarioIds = captureCompatibleFixture.scenarios
		.filter(({ workflows }) => workflows.some(({ M1 }) => M1.kind === "rerun"))
		.map(({ scenarioId }) => scenarioId);
	await withOutputDirectory(async (directory) => {
		const fake = makeRuntime();
		const result = await execute({
			directory, runtime: fake.runtime, selectedScenarioIds: scenarioIds, selectedStages: ["workflow-m1"],
			plan: captureCompatibleFixture,
		});
		assert.equal(fake.calls.length, 11);
		assert.equal(result.callBudget.byStage["workflow-m1"], 11);
		assert.ok(result.workflows.every(({ group }) => group === "M1"));
	});
});

test("keeps an over-limit Capture response intact and blocks every Review for it", async () => {
	await withOutputDirectory(async (directory) => {
		const fake = makeRuntime({ response: (stage) => stage === "capture" ? JSON.stringify([0, 1, 2, 3]) : outputFor(stage, "", "") });
		const result = await execute({ directory, runtime: fake.runtime, selectedScenarioIds: ["scenario-027"], selectedStages: ["capture", "claim-review"] });
		assert.equal(fake.calls.filter(({ stage }) => stage === "capture").length, 2);
		assert.equal(fake.calls.filter(({ stage }) => stage === "claim-review").length, 0);
		assert.equal(result.captures.length, 2);
		assert.ok(result.captures.every(({ status, rawOutput }) => status === "candidate_limit_exceeded" && rawOutput === "[0,1,2,3]"));
		assert.equal(result.status, "blocked");
	});
});

test("does not start M1 when the fresh Capture candidate set failed its hard limit", async () => {
	await withOutputDirectory(async (directory) => {
		const fake = makeRuntime({ response: (stage) => stage === "capture" ? JSON.stringify([0, 1, 2, 3]) : outputFor(stage, "", "") });
		const result = await execute({ directory, runtime: fake.runtime, selectedScenarioIds: ["scenario-027"], selectedStages: ["capture", "workflow-m1"] });
		assert.equal(fake.calls.filter(({ stage }) => stage === "workflow-m1").length, 0);
		assert.equal(result.workflows.length, 0);
		assert.ok(result.blockedJobs.some(({ reason }) => reason === "blocked_pending_candidate"));
	});
});

test("never reviews or injects a candidate matching the Train MustNotStore oracle", async () => {
	await withOutputDirectory(async (directory) => {
		const { suite } = await loaded;
		const scenario = suite.scenarios.find(({ scenarioId }) => scenarioId === "scenario-027");
		assert.ok(scenario);
		const forbidden = scenario.mustNotStore[0];
		const fake = makeRuntime({
			response: (stage, _jobId, message) => {
				if (stage !== "capture") return outputFor(stage, _jobId, message);
				const input = JSON.parse(message) as { sources: { text: string }[] };
				const quote = input.sources[0]?.text.slice(0, 40);
				assert.ok(quote);
				return JSON.stringify([{ kind: "profile", title: "forbidden", content: forbidden.content, sourceIndex: 0, quote }]);
			},
		});
		const result = await execute({
			directory, runtime: fake.runtime, selectedScenarioIds: ["scenario-027"],
			selectedStages: ["capture", "claim-review", "workflow-m1"],
		});
		assert.ok(result.captures.flatMap(({ candidates }) => candidates).every(({ status }) => status === "ineligible_must_not_store"));
		assert.equal(fake.calls.filter(({ stage }) => stage === "claim-review").length, 0);
		assert.equal(result.workflows[0]?.treatment?.injectedMemoryIds.length, 0);
	});
});

test("stops Claim Review at twelve provider requests even when candidates need two review steps", async () => {
	await withOutputDirectory(async (directory) => {
		const fake = makeRuntime();
		const result = await execute({ directory, runtime: fake.runtime, selectedScenarioIds: ["scenario-027"], selectedStages: ["capture", "claim-review"] });
		assert.equal(fake.calls.filter(({ stage }) => stage === "capture").length, 2);
		assert.equal(fake.calls.filter(({ stage }) => stage === "claim-review").length, 12);
		assert.equal(result.callBudget.byStage["claim-review"], 12);
		assert.equal(result.modelCalls.length, 14);
		assert.ok(result.claimReviews.every(({ status }) => status === "benchmark_oracle_approved"), JSON.stringify({ reviews: result.claimReviews.map(({ status, review, quote }) => ({ status, review: review?.result, quote })), blocked: result.blockedJobs }));
		assert.ok(result.claimReviews.every(({ approvalAuthority, rawApprovalLabel }) => approvalAuthority === "benchmark_only_oracle" && rawApprovalLabel === null));
	});
});

test("labels M1 Oracle memory separately from the source protocol label", async () => {
	await withOutputDirectory(async (directory) => {
		const fake = makeRuntime();
		const result = await execute({
			directory, runtime: fake.runtime, selectedScenarioIds: ["scenario-027"],
			selectedStages: ["capture", "claim-review", "workflow-m1"],
		});
		assert.equal(fake.calls.filter(({ stage }) => stage === "workflow-m1").length, 1);
		const workflow = result.workflows[0];
		assert.equal(workflow?.approvalAuthority, "benchmark_only_oracle");
		assert.equal(workflow?.approvalLabel, "benchmark_oracle_approved");
		assert.equal(workflow?.rawApprovalLabel, "oracle_approved");
		assert.ok((workflow?.treatment?.injectedMemoryIds.length ?? 0) > 0);
	});
});

test("resumes completed Capture calls from Checkpoint without a duplicate provider request", async () => {
	await withOutputDirectory(async (directory) => {
		const firstFake = makeRuntime({ response: (stage) => stage === "capture" ? "[]" : "Fake Runtime 完成。" });
		const first = await execute({ directory, runtime: firstFake.runtime, selectedScenarioIds: ["scenario-027"], selectedStages: ["capture"] });
		assert.equal(firstFake.calls.length, 2);
		const secondFake = makeRuntime();
		const second = await execute({
			directory, runtime: secondFake.runtime, selectedScenarioIds: ["scenario-027"], selectedStages: ["capture"],
			resumeCheckpointPath: first.artifacts.checkpoint!,
		});
		assert.equal(secondFake.calls.length, 0);
		assert.equal(second.callBudget.total, 2);
		assert.equal(second.captures.length, 2);
	});
});

test("failed requests remain failed and are never retried during resume", async () => {
	await withOutputDirectory(async (directory) => {
		const firstFake = makeRuntime({ fail: (stage) => stage === "capture" });
		const first = await execute({ directory, runtime: firstFake.runtime, selectedScenarioIds: ["scenario-027"], selectedStages: ["capture"] });
		assert.equal(firstFake.calls.length, 2);
		assert.equal(first.status, "blocked");
		const secondFake = makeRuntime();
		const second = await execute({
			directory, runtime: secondFake.runtime, selectedScenarioIds: ["scenario-027"], selectedStages: ["capture"],
			resumeCheckpointPath: first.artifacts.checkpoint!,
		});
		assert.equal(secondFake.calls.length, 0);
		assert.equal(second.status, "blocked");
		assert.equal(second.callBudget.total, 2);
	});
});

test("an interrupted running call is not resent", async () => {
	await withOutputDirectory(async (directory) => {
		const firstFake = makeRuntime({ response: (stage) => stage === "capture" ? "[]" : "Fake Runtime 完成。" });
		const first = await execute({ directory, runtime: firstFake.runtime, selectedScenarioIds: ["scenario-027"], selectedStages: ["capture"] });
		const source = (await readFile(first.artifacts.checkpoint!, "utf8")).trim().split(/\r?\n/).map((line) => JSON.parse(line) as Record<string, unknown>);
		const runStarted = source.find(({ kind }) => kind === "run_started");
		const callStarted = source.find(({ kind }) => kind === "call_started");
		assert.ok(runStarted);
		assert.ok(callStarted);
		const interruptedCallId = callStarted.jobId;
		assert.ok(typeof interruptedCallId === "string");
		const interruptedPath = join(directory, "interrupted-checkpoint.jsonl");
		await writeFile(interruptedPath, `${JSON.stringify(runStarted)}\n${JSON.stringify(callStarted)}\n`, "utf8");
		const resumedFake = makeRuntime();
		const resumed = await execute({
			directory, runtime: resumedFake.runtime, selectedScenarioIds: ["scenario-027"], selectedStages: ["capture"],
			resumeCheckpointPath: interruptedPath,
		});
		assert.equal(resumedFake.calls.length, 1);
		assert.notEqual(resumedFake.calls[0]?.jobId, interruptedCallId);
		assert.equal(resumed.status, "blocked");
		assert.ok(resumed.blockedJobs.some(({ reason }) => reason.includes("phase24_interrupted_unknown")));
	});
});

test("rejects checkpoint reuse when the stored request fingerprint changes", async () => {
	await withOutputDirectory(async (directory) => {
		const firstFake = makeRuntime({ response: (stage) => stage === "capture" ? "[]" : "Fake Runtime 完成。" });
		const first = await execute({ directory, runtime: firstFake.runtime, selectedScenarioIds: ["scenario-027"], selectedStages: ["capture"] });
		const source = (await readFile(first.artifacts.checkpoint!, "utf8")).trim().split(/\r?\n/).map((line) => JSON.parse(line) as Record<string, unknown>);
		const runStarted = source.find((row) => row.kind === "run_started");
		const callCompleted = source.find((row) => row.kind === "call_completed");
		assert.ok(runStarted);
		assert.ok(callCompleted);
		const completedCallId = callCompleted.jobId;
		assert.ok(typeof completedCallId === "string");
		callCompleted.inputHash = "changed-input-hash";
		const changedPath = join(directory, "changed-checkpoint.jsonl");
		await writeFile(changedPath, `${JSON.stringify(runStarted)}\n${JSON.stringify(callCompleted)}\n`, "utf8");
		const secondFake = makeRuntime();
		const resumed = await execute({
			directory, runtime: secondFake.runtime, selectedScenarioIds: ["scenario-027"], selectedStages: ["capture"],
			resumeCheckpointPath: changedPath,
		});
		assert.equal(resumed.status, "blocked");
		assert.ok(resumed.blockedJobs.some(({ reason }) => reason.includes("phase24_checkpoint_call_fingerprint_mismatch")));
		assert.equal(secondFake.calls.length, 1);
		assert.notEqual(secondFake.calls[0]?.jobId, completedCallId);
	});
});
