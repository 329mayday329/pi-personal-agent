import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CodingTests } from "../src/coding-tests.ts";
import { CodingWorkspaces } from "../src/coding-workspace.ts";
import { runCodingWorkflow } from "../src/coding-workflow.ts";
import { contextPacketMetadata, createContextPacket } from "../src/context-packet.ts";
import { EventInbox } from "../src/event-inbox.ts";
import { resolvePolicy } from "../src/runtime-policy.ts";
import { sandboxExecutionSummary, type SandboxExecution } from "../src/sandbox-result.ts";
import {
	CODING_DIFF, CODING_PATCH_APPLY, CODING_PATCH_PREVIEW, CODING_TEST_REQUEST, type TurnTools,
} from "../src/runtime-tools.ts";
import { RunTrace } from "../src/run-trace.ts";
import type { DelegateRuntime } from "../src/adaptive-workflow.ts";

const sourcePath = "module/src/main/java/example/Counter.java";

test("Code、Test、Review 协作并在审批和进程重启后续跑同一任务图", async (context) => {
	const root = await mkdtemp(join(tmpdir(), "personal-coding-workflow-"));
	context.after(async () => {
		codingTests.close();
		inbox.close();
		await rm(root, { recursive: true, force: true });
	});
	const source = join(root, "source");
	await mkdir(dirname(join(source, sourcePath)), { recursive: true });
	await writeFile(join(source, sourcePath), "class Counter { int count() { return 1; } }\n");
	const workspaceRoot = join(root, "workspaces");
	const database = join(root, "inbox.sqlite");
	const testsDatabase = join(root, "tests.sqlite");
	let inbox = new EventInbox(database);
	let codingTests = new CodingTests(testsDatabase, join(root, "test-snapshots"), {
		reconcile: async () => {},
		run: async (_workspace, selection) => {
			assert.deepEqual(selection, { module: "demo", test: "CounterTest" });
			return { kind: "passed", count: 1 };
		},
	});
	const turn = { taskKind: "repo-coding" as const, projectId: "shortlink", message: "让计数返回 2", sourcePaths: [] };
	const event = inbox.enqueue("coding-workflow-run", "session", turn, 100);
	const run = inbox.codingRuns.byEvent(event.id);
	assert.ok(run);
	const firstClaim = inbox.claim(100, 100);
	assert.ok(firstClaim);
	const workspaces = new CodingWorkspaces(workspaceRoot, new Map([["shortlink", source]]));
	const firstWorkspace = await workspaces.checkout("shortlink", run.workspaceId);
	assert.ok(firstWorkspace);
	inbox.codingRuns.setWorkspace(event.id, firstClaim.lease, firstWorkspace.reference, 101);
	const firstTools = codingTests.tools(firstWorkspace);
	const policy = resolvePolicy({}, firstTools);
	const firstTrace = new RunTrace([], [], undefined, (checkpoint) =>
		inbox.codingTasks.saveTraceCheckpoint(event.id, firstClaim.lease, run.runId, checkpoint, Date.now()));
	const contextPacket = createContextPacket({
		runId: run.runId,
		sessionId: "session",
		phase: "planning",
		blocks: [
			{ kind: "system_policy", content: "编码安全约束" },
			{ kind: "user_request", content: turn.message },
			{ kind: "harness_profile", content: "先检查补丁再验证" },
			{ kind: "memories", content: "项目使用 Java" },
			{ kind: "skills", content: "已批准技能：先检查入口，再沿调用链核对实现。" },
			{ kind: "evidence", content: "原始源码：class Counter { int count() { return 1; } }" },
		],
	});
	firstTrace.setContextPacket(contextPacketMetadata(contextPacket));
	const phaseContexts = new Map<string, { message: string; context: string }>();
	let testId = "";
	let codeCalls = 0;
	let reviewCalls = 0;
	const runtime: DelegateRuntime = async ({ role, message, tools, context: runtimeContext }) => {
		phaseContexts.set(role, { message, context: runtimeContext });
		if (role === "planner") return JSON.stringify({ tasks: [
			{ id: "implement-fix", role: "code", objective: "修复计数返回值", dependsOn: [] },
			{ id: "select-test", role: "test", objective: "选择定向回归测试", dependsOn: ["implement-fix"] },
			{ id: "review-change", role: "review", objective: "核对差异和测试", dependsOn: ["select-test"] },
		] });
		if (role === "coder") {
			codeCalls++;
			assert.ok(tools);
			assert.ok(tools.names.includes(CODING_PATCH_PREVIEW));
			assert.ok(tools.names.includes(CODING_PATCH_APPLY));
			assert.equal(tools.names.includes(CODING_TEST_REQUEST), false);
			const preview = await tools.invoke(CODING_PATCH_PREVIEW, {
				path: sourcePath, before: "return 1", after: "return 2",
			});
			assert.equal(preview.isError, undefined, preview.text);
			const patch = JSON.parse(preview.text) as { patchId: string };
			assert.equal((await tools.invoke(CODING_PATCH_APPLY, { patchId: patch.patchId })).isError, undefined);
			return JSON.stringify({ kind: "completed", summary: "计数实现返回 2。" });
		}
		if (role === "test_designer") {
			assert.ok(tools);
			assert.ok(tools.names.includes(CODING_DIFF));
			assert.equal(tools.names.includes(CODING_PATCH_APPLY), false);
			return JSON.stringify({ kind: "selected", module: "demo", test: "CounterTest" });
		}
		if (role === "code_reviewer") {
			reviewCalls++;
			assert.ok(tools);
			assert.equal(tools.names.includes(CODING_PATCH_APPLY), false);
			assert.match((await tools.invoke(CODING_DIFF, {})).text, /return 2/);
			return JSON.stringify({ kind: "accepted", summary: "补丁正确且定向测试通过。" });
		}
		throw new Error(`unexpected role ${role}`);
	};
	const first = await runCodingWorkflow({
		runId: run.runId, eventId: event.id, lease: firstClaim.lease, goal: turn.message, contextPacket,
		workspace: firstWorkspace, tools: firstTools, tasks: inbox.codingTasks, policy, trace: firstTrace, runtime,
	});
	assert.equal(first.kind, "approval_required");
	if (first.kind !== "approval_required") throw new Error("test approval was not requested");
	testId = first.testId;
	firstTrace.planning({ kind: "coding_action", revision: first.revision, taskId: first.stepId, role: "test",
		action: "select_test", inputDigest: first.digest, outcome: "approval_required",
		resultDigest: "d".repeat(64), resultLength: 20 }, [firstTrace.checkpoint().nextId - 1]);
	firstTrace.finish(null, "coding_approval_required", 100);
	assert.equal(codeCalls, 1);
	inbox.awaitCodingTest(firstClaim, {
		runId: first.runId, workspaceId: first.workspaceId, revision: first.revision, stepId: first.stepId,
		testId: first.testId, digest: first.digest, selection: first.selection,
	}, 102);
	codingTests.close();
	inbox.close();

	inbox = new EventInbox(database);
	codingTests = new CodingTests(testsDatabase, join(root, "test-snapshots"), {
		reconcile: async () => {},
		run: async (_workspace, _selection, context) => ({ kind: "passed", count: 1, execution: {
			...context,
			imageDigest: "sha256:image-digest",
			policyVersion: "java-test-v1",
			commandProfile: "java-maven-test",
			exitCode: 0,
			elapsedMs: 15,
			timedOut: false,
			oomKilled: false,
			resourceUsage: { cpuUsageMicros: 100, memoryPeakBytes: 1024, oomKillCount: 0 },
			counts: { count: 1, testsRun: 1, failures: 0, errors: 0, skipped: 0 },
			stdout: "PRIVATE_TEST_OUTPUT",
			stderr: "",
			stdoutTruncated: false,
			stderrTruncated: false,
			artifactReferences: [],
			artifactCollectionWarning: null,
			cleanupStatus: "succeeded",
			cleanupErrors: [],
		} satisfies SandboxExecution }),
	});
	const recoveredWorkspace = await new CodingWorkspaces(workspaceRoot, new Map([["shortlink", source]]))
		.checkout("shortlink", run.workspaceId);
	assert.ok(recoveredWorkspace);
	const receipt = await codingTests.approve(recoveredWorkspace, testId, first.digest);
	assert.equal(receipt?.kind, "receipt");
	if (receipt?.kind !== "receipt") throw new Error("approved test receipt is missing");
	assert.equal(receipt.receipt.status, "passed");
	assert.ok(receipt.receipt.execution);
	assert.equal(inbox.resumeCodingTest(run.workspaceId, testId, "passed", 110,
		sandboxExecutionSummary(receipt.receipt.execution)), true);
	const resumedClaim = inbox.claim(110, 100);
	assert.ok(resumedClaim);
	const resumedTools: TurnTools = codingTests.tools(recoveredWorkspace);
	const resumedTrace = new RunTrace([], [], inbox.codingTasks.traceCheckpoint(run.runId), (checkpoint) =>
		inbox.codingTasks.saveTraceCheckpoint(event.id, resumedClaim.lease, run.runId, checkpoint, Date.now()));
	const resumed = await runCodingWorkflow({
		runId: run.runId, eventId: event.id, lease: resumedClaim.lease, goal: turn.message, contextPacket,
		workspace: recoveredWorkspace, tools: resumedTools, tasks: inbox.codingTasks,
		policy: resolvePolicy({}, resumedTools), trace: resumedTrace, runtime,
	});
	assert.equal(resumed.kind, "completed");
	assert.equal(reviewCalls, 1);
	const completedTrace = resumedTrace.finish(null, "completed", 20);
	assert.deepEqual(completedTrace.steps.filter(({ kind }) => kind === "coding_action").map((step) =>
		step.kind === "coding_action" ? `${step.action}:${step.outcome}` : ""),
		["implement:completed", "select_test:approval_required", "execute_test:passed", "review:accepted"]);
	const executionAction = completedTrace.steps.find((step) => step.kind === "coding_action" && step.action === "execute_test");
	assert.ok(executionAction?.kind === "coding_action" && executionAction.sandbox);
	if (executionAction?.kind !== "coding_action" || executionAction.sandbox === undefined) assert.fail();
	assert.equal(executionAction.sandbox.attemptId, receipt.receipt.execution.attemptId);
	assert.equal(executionAction.sandbox.resourceUsage.memoryPeakBytes, 1024);
	assert.equal(executionAction.sandbox.counts.testsRun, 1);
	assert.doesNotMatch(JSON.stringify(completedTrace), /PRIVATE_TEST_OUTPUT|stdout/);
	const plannerContext = phaseContexts.get("planner");
	const codeContext = phaseContexts.get("coder");
	const testContext = phaseContexts.get("test_designer");
	const reviewContext = phaseContexts.get("code_reviewer");
	assert.ok(plannerContext && codeContext && testContext && reviewContext);
	assert.match(plannerContext.context, /"phase":"planning"/);
	assert.match(plannerContext.context, /已批准技能/);
	assert.match(codeContext.context, /已批准技能/);
	assert.match(testContext.context, /已批准技能/);
	assert.match(reviewContext.context, /已批准技能/);
	assert.match(codeContext.message, /原始源码/);
	assert.match(testContext.message, /当前工作区差异/);
	assert.match(testContext.message, /return 2/);
	assert.doesNotMatch(testContext.message, /原始源码/);
	assert.match(reviewContext.context, /passed/);
	assert.match(reviewContext.context, /"taskGoal"/);
	assert.match(reviewContext.context, /"completedSteps"/);
	assert.match(reviewContext.context, /"verifiedFindings"/);
	assert.match(reviewContext.context, /"evidenceReferences"/);
	assert.match(reviewContext.context, /"unresolvedIssues"/);
	assert.match(reviewContext.context, /"nextActions"/);
	assert.match(reviewContext.context, /"importantConstraints"/);
	assert.match(reviewContext.message, /return 2/);
	assert.notEqual(plannerContext.context, codeContext.context);
	assert.notEqual(codeContext.context, testContext.context);
	assert.notEqual(testContext.context, reviewContext.context);
	const contextStep = completedTrace.steps.find(({ kind }) => kind === "context");
	assert.equal(contextStep?.kind, "context");
	if (contextStep?.kind !== "context") assert.fail();
	assert.deepEqual(contextStep.phasePackets?.map(({ phase }) => phase), ["planning", "execution", "testing", "review"]);
	assert.ok(contextStep.phasePackets?.every(({ parentPacketId }) => parentPacketId === contextPacket.packetId));
	if (resumed.kind === "completed") inbox.complete(resumedClaim, resumed.reply);
	assert.equal(inbox.get(event.id)?.status, "completed");
	assert.equal(inbox.codingRuns.get(run.runId)?.workspaceId, run.workspaceId);
	assert.deepEqual(inbox.codingTasks.latest(run.runId)?.steps.map(({ role, status }) => ({ role, status })), [
		{ role: "code", status: "completed" },
		{ role: "test", status: "completed" },
		{ role: "review", status: "completed" },
	]);
});
