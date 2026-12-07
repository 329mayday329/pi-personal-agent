// Exercises the HTTP gateway and the Pi process boundary without calling a model API.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { DelegateRuntime } from "../src/adaptive-workflow.ts";
import { CALENDAR_REQUEST, type CalendarAction, type CalendarConnector } from "../src/calendar-action.ts";
import { CodingTests } from "../src/coding-tests.ts";
import { CodingWorkspaces, workspaceGit } from "../src/coding-workspace.ts";
import type { Approval } from "../src/approval-store.ts";
import { EventInbox, type PersonalEvent } from "../src/event-inbox.ts";
import { EvolutionEngine } from "../src/evolution-engine.ts";
import type { BilibiliBrowserClient } from "../src/daily-intelligence.ts";
import type { DailyIntelligenceReport } from "../src/daily-intelligence.ts";
import { DailyIntelligenceStore } from "../src/daily-intelligence-store.ts";
import { createGateway } from "../src/gateway.ts";
import { JavaContextEvolution } from "../src/java-context-evolution.ts";
import { replayRun } from "../src/run-trace.ts";
import type { MemoryCandidate } from "../src/memory-candidate-store.ts";
import { MemoryCapture } from "../src/memory-capture.ts";
import { MemoryEngine } from "../src/memory-engine.ts";
import type { MemoryRolloutSummary } from "../src/memory-rollout-summary.ts";
import { createPiDelegateRuntime, createPiEvaluationRuntime, createPiRuntime, type EvaluationRuntime } from "../src/pi-runtime.ts";
import { PolicyEvolution } from "../src/policy-evolution.ts";
import type { ProfileRecord } from "../src/profile-store.ts";
import { CODING_PATCH_APPLY, CODING_PATCH_PREVIEW, CODING_TEST_REQUEST, JAVA_READ, REPO_READ, REPO_SEARCH } from "../src/runtime-tools.ts";
import { Scheduler, type Schedule } from "../src/scheduler.ts";
import { SessionManager } from "../src/session-manager.ts";
import { ToolRouter } from "../src/tool-router.ts";
import { type Trajectory, TrajectoryStore } from "../src/trajectory-store.ts";
import { startWorker } from "../src/worker.ts";
import { createWorkflow } from "../src/workflow-manager.ts";

const TOKEN = "gateway-test-token-with-enough-characters";

test("reuses the Pi session after reopening the gateway and isolates other sessions", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-test-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const runtime = createPiRuntime(fileURLToPath(new URL("./faux-pi.mjs", import.meta.url)), dir, dir);
	const open = () =>
		start(new SessionManager(join(dir, "index.sqlite"), runtime), new MemoryEngine(join(dir, "memory.sqlite")));
	const first = await open();
	let sessionId: string;
	try {
		const page = await fetch(first.base);
		assert.equal(page.status, 200);
		assert.match(await page.text(), /<form id="chat">/);
		assert.equal((await fetch(`${first.base}/chat.js`)).status, 200);
		const unauthorized = await fetch(`${first.base}/v1/sessions`, { method: "POST" });
		assert.equal(unauthorized.status, 401);
		const created = await post(first.base, "/v1/sessions");
		assert.equal(created.status, 201);
		assert.equal(created.headers.get("content-type"), "application/json; charset=utf-8");
		({ sessionId } = (await created.json()) as { sessionId: string });
		const reply = await post(first.base, `/v1/sessions/${sessionId}/messages`, { message: "@first" });
		assert.match((await reply.json() as { reply: string }).reply, /^@first\n你是 Pi Personal Agent。/);
	} finally {
		await first.close();
	}
	const second = await open();
	try {
		const path = `/v1/sessions/${sessionId}/messages`;
		assert.equal((await post(second.base, path, { message: " " })).status, 400);
		assert.equal((await post(second.base, path, { message: "x".repeat(65_536) })).status, 413);
		const reply = await post(second.base, path, { message: "second" });
		assert.match((await reply.json() as { reply: string }).reply, /^@first → second\n你是 Pi Personal Agent。/);
		assert.equal((await post(second.base, "/v1/sessions/missing/messages", { message: "hello" })).status, 404);
		const created = await post(second.base, "/v1/sessions");
		const other = (await created.json()) as { sessionId: string };
		const otherReply = await post(second.base, `/v1/sessions/${other.sessionId}/messages`, { message: "other" });
		assert.match((await otherReply.json() as { reply: string }).reply, /^other\n你是 Pi Personal Agent。/);
	} finally {
		await second.close();
	}
});

test("loads selected memory details on demand through a scoped runtime tool", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-memory-read-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const memory = new MemoryEngine(":memory:");
	const fullContent = "缓存分析方法：先检查入口，再沿调用链核对读写和失效策略。".repeat(12);
	const entry = memory.longTerm.add({
		kind: "procedural", projectId: null, taskKind: null, title: "缓存分析技能", content: fullContent,
		source: "已批准技能", sourceType: "trajectory", sourceRef: "trace-1", sourceQuote: fullContent, sourceRevision: null,
	}, Date.now(), "用户批准技能");
	const runtime = createPiRuntime(fileURLToPath(new URL("./faux-pi.mjs", import.meta.url)), dir, dir);
	const sessions = new SessionManager(join(dir, "sessions.sqlite"), runtime);
	const running = await start(sessions, memory);
	try {
		const response = await post(running.base, `/v1/sessions/${sessions.create()}/messages`, {
			message: `@read-memory ${entry.id} ${entry.version} 请继续使用之前记忆中的缓存分析技能。`,
		});
		assert.equal(response.status, 200);
		const { reply, traceId } = await response.json() as { reply: string; traceId: string };
		assert.match(reply, /沿调用链核对读写和失效策略/);
		const run = running.trajectories.get(traceId)?.run;
		assert.ok(run);
		const tool = run.steps.find((step) => step.kind === "tool");
		assert.equal(tool?.kind, "tool");
		if (tool?.kind !== "tool") throw new Error("memory read action was not traced");
		assert.equal(tool.action.name, "memory-read");
		assert.equal(JSON.stringify(tool).includes(entry.id), false);
	} finally {
		await running.close();
	}
});

test("searches an unindexed memory topic on demand and records its version", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-memory-search-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const memory = new MemoryEngine(":memory:");
	const fullContent = "青铜天鹅主题的详细流程。".repeat(30) + " PRIVATE_END";
	const target = memory.longTerm.add({
		kind: "semantic", projectId: "project-a", taskKind: "repo-research", title: "青铜天鹅主题", content: fullContent,
		source: "测试来源", sourceType: "source", sourceRef: null, sourceQuote: fullContent, sourceRevision: null,
	}, Date.now(), "测试");
	for (let index = 0; index < 7; index++) {
		memory.longTerm.add({
			kind: "semantic", projectId: "project-a", taskKind: "repo-research", title: `无关主题 ${index}`,
			content: `无关资料 ${index}`, source: "测试来源", sourceType: "source", sourceRef: null,
			sourceQuote: `无关资料 ${index}`, sourceRevision: null,
		}, Date.now(), "测试");
	}
	memory.longTerm.add({
		kind: "semantic", projectId: "project-b", taskKind: "repo-research", title: "青铜天鹅外部项目",
		content: "不得读取外部项目资料。", source: "测试来源", sourceType: "source", sourceRef: null,
		sourceQuote: "不得读取外部项目资料。", sourceRevision: null,
	}, Date.now(), "测试");
	const runtime = createPiRuntime(fileURLToPath(new URL("./faux-pi.mjs", import.meta.url)), dir, dir);
	const sessions = new SessionManager(join(dir, "sessions.sqlite"), runtime);
	const running = await start(sessions, memory);
	try {
		const response = await post(running.base, `/v1/sessions/${sessions.create()}/messages`, {
			message: "记忆 @search-memory", taskKind: "conversation", projectId: "project-a",
		});
		assert.equal(response.status, 200);
		const { reply, traceId } = await response.json() as { reply: string; traceId: string };
		assert.match(reply, /PRIVATE_END/);
		assert.doesNotMatch(reply, /不得读取外部项目资料/);
		const trace = running.trajectories.get(traceId);
		assert.ok(trace);
		assert.ok(trace.run);
		assert.deepEqual(trace.memoryReferences, [{ id: target.id, version: target.version }]);
		const contextStep = trace.run.steps.find((step) => step.kind === "context");
		assert.equal(contextStep?.kind, "context");
		if (contextStep?.kind !== "context") throw new Error("memory context step was not recorded");
		assert.deepEqual(contextStep.checkpoint?.memoryReferences, [{ id: target.id, version: target.version }]);
		const tools = trace.run.steps.filter((step) => step.kind === "tool");
		assert.deepEqual(tools?.map((step) => step.kind === "tool" ? step.action.name : "unknown"), ["memory-search", "memory-read"]);
		assert.doesNotMatch(JSON.stringify(tools), /青铜天鹅|PRIVATE_END/);
	} finally {
		await running.close();
	}
});

test("rejects overlapping turns for one session and lets a failed turn release it", async () => {
	const gate = Promise.withResolvers<string>();
	const started = Promise.withResolvers<void>();
	const sessions = new SessionManager(":memory:", async (_sessionId, message) => {
		if (message === "next") return "ready";
		started.resolve();
		return gate.promise;
	});
	const running = await start(sessions);
	try {
		const path = `/v1/sessions/${sessions.create()}/messages`;
		const first = post(running.base, path, { message: "first" });
		await started.promise;
		assert.equal((await post(running.base, path, { message: "overlap" })).status, 409);
		gate.reject(new Error("provider unavailable"));
		assert.equal((await first).status, 502);
		const next = await post(running.base, path, { message: "next" });
		assert.equal((await next.json() as { reply: string }).reply, "ready");
	} finally {
		gate.resolve("");
		await running.close();
	}
});

test("uses persisted Java preferences only for Java research and stops loading them after deletion", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-profile-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const runtime = createPiRuntime(fileURLToPath(new URL("./faux-pi.mjs", import.meta.url)), dir, dir);
	const sqlite = join(dir, "memory.sqlite");
	const preferences = { architectureFirst: true, traceCalls: true, conciseCode: true, interviewSummary: true };
	const saved = new MemoryEngine(sqlite);
	saved.setJavaResearch(preferences);
	saved.close();
	const sessions = new SessionManager(":memory:", runtime);
	const memory = new MemoryEngine(sqlite);
	const running = await start(sessions, memory);
	try {
		const profileUrl = `${running.base}/v1/preferences/java-research`;
		const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
		const loaded = await fetch(profileUrl, { headers });
		assert.deepEqual(await loaded.json(), { preferences });
		const invalid = await fetch(profileUrl, { method: "PUT", headers, body: JSON.stringify({ traceCalls: true }) });
		assert.equal(invalid.status, 400);
		const configured = await fetch(profileUrl, { method: "PUT", headers, body: JSON.stringify(preferences) });
		assert.equal(configured.status, 200);
		const route = `/v1/sessions/${sessions.create()}/messages`;
		const ordinary = await post(running.base, route, { message: "普通对话" });
		const ordinaryReply = (await ordinary.json() as { reply: string }).reply;
		assert.match(ordinaryReply, /^普通对话\n你是 Pi Personal Agent。/);
		assert.doesNotMatch(ordinaryReply, /Java 仓库分析执行计划/);
		const research = await post(running.base, route, { message: "分析项目", taskKind: "java-research" });
		const { reply } = (await research.json()) as { reply: string };
		assert.match(reply, /用户本轮的明确要求优先/);
		assert.match(reply, /1\. 先用.*架构.*2\. 沿源码.*调用链.*短代码片段.*面试总结/s);
		const deleted = await fetch(profileUrl, { method: "DELETE", headers });
		assert.deepEqual(await deleted.json(), { preferences: null });
		const next = await post(running.base, route, { message: "重新分析", taskKind: "java-research" });
		const nextResult = (await next.json()) as { reply: string };
		assert.match(nextResult.reply, /说明结论依赖的证据/);
		assert.doesNotMatch(nextResult.reply, /先用简短架构图|沿源码中的真实调用链|短代码片段|面试总结/);
	} finally {
		await running.close();
	}
});

test("routes only selected repository sources into the Java turn", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-sources-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const repo = join(dir, "repo");
	const outside = join(dir, "outside");
	await mkdir(repo);
	await mkdir(outside);
	await writeFile(join(repo, "Service.java"), "class Service { }");
	await writeFile(join(repo, "Large.java"), "x".repeat(32 * 1024 + 1));
	await writeFile(join(outside, "Private.java"), "class Private { }");
	await symlink(outside, join(repo, "jump"), process.platform === "win32" ? "junction" : "dir");
	const messages: string[] = [];
	const sessions = new SessionManager(":memory:", async (_sessionId, message) => {
		messages.push(message);
		return "done";
	});
	const running = await start(sessions, new MemoryEngine(":memory:"), new ToolRouter(await realpath(repo)));
	try {
		const route = `/v1/sessions/${sessions.create()}/messages`;
		const send = (sourcePaths: string[]) =>
			post(running.base, route, { message: "分析", taskKind: "java-research", sourcePaths });
		assert.deepEqual(await (await send(["../outside/Private.java"])).json(), { error: "invalid_source" });
		assert.deepEqual(await (await send(["jump/Private.java"])).json(), { error: "invalid_source" });
		assert.deepEqual(await (await send(["Large.java"])).json(), { error: "source_too_large" });
		assert.deepEqual(await (await send(["Missing.java"])).json(), { error: "source_unavailable" });
		assert.deepEqual(messages, []);
		assert.equal((await send(["Service.java"])).status, 200);
		assert.match(messages[0], /"path":"Service\.java","content":"class Service \{ \}"/);
	} finally {
		await running.close();
	}
});

test("allows a Pi turn to search and read Java with line numbers and records the denied escape", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-tools-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const repo = join(dir, "repo");
	await mkdir(repo);
	await writeFile(join(repo, "Service.java"), "class Service {\n  void start() { run(); }\n}\n");
	await writeFile(join(dir, "Private.java"), "void start() { privateData(); }");
	await symlink(dir, join(repo, "jump"), process.platform === "win32" ? "junction" : "dir");
	const runtime = createPiRuntime(fileURLToPath(new URL("./faux-pi.mjs", import.meta.url)), dir, dir);
	const sessions = new SessionManager(":memory:", runtime);
	const running = await start(sessions, new MemoryEngine(":memory:"), new ToolRouter(await realpath(repo)));
	try {
		const route = `/v1/sessions/${sessions.create()}/messages`;
		const response = await post(running.base, route, { message: "@follow-java-call", taskKind: "java-research" });
		assert.equal(response.status, 200);
		const { reply, traceId } = (await response.json()) as { reply: string; traceId: string };
		assert.match(reply, /Service\.java:2: void start\(\) \{ run\(\); \}/);
		assert.match(reply, /2:   void start\(\) \{ run\(\); \} true invalid_source/);
		assert.doesNotMatch(reply, /privateData/);
		assert.deepEqual(running.trajectories.recent(1)[0].toolCalls?.map(({ name, outcome }) => [name, outcome]), [
			["personal_java_search", "completed"],
			["personal_java_read", "completed"],
			["personal_java_read", "failed"],
		]);
		const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
		const url = `${running.base}/v1/trajectories/${traceId}`;
		const replayResponse = await fetch(`${url}/replay`, { headers });
		assert.equal(replayResponse.status, 200);
		const replay = await replayResponse.json() as { outcome: string; toolSteps: number; divergences: number[] };
		assert.equal(replay.outcome, "completed");
		assert.equal(replay.toolSteps, 3);
		assert.deepEqual(replay.divergences, []);
		const run = running.trajectories.get(traceId)?.javaRun;
		assert.ok(run);
		assert.deepEqual(run.steps.find((step) => step.kind === "model")?.usage, {
			tokens: 85, costUsd: 0.001, costSource: "catalog",
		});
		const divergent = replayRun(run, (step) => step.action.name === "search"
			? { kind: "failed", reason: "execution_failed" }
			: step.observation);
		assert.equal(divergent.divergences.length, 1);
		const review = await fetch(`${url}/review`, { method: "PUT", headers,
			body: JSON.stringify({ outcome: "needs_correction", missingEvidence: true, corrections: 1 }) });
		assert.equal(review.status, 200);
		const dataset = await (await fetch(`${running.base}/v1/trajectory-dataset/java-research`, { headers })).text();
		assert.match(dataset, /needs_correction/);
		assert.match(dataset, new RegExp(traceId));
		assert.doesNotMatch(dataset, /start\(\)|Private\.java|Service\.java|@follow-java-call/);
	} finally {
		await running.close();
	}
});

async function start(
	sessions: SessionManager,
	memory = new MemoryEngine(":memory:"),
	tools?: ToolRouter,
	inbox = new EventInbox(":memory:"),
	calendar?: CalendarConnector,
	bilibiliBrowser?: BilibiliBrowserClient,
	memoryCapture?: MemoryCapture,
	evaluateContext?: EvaluationRuntime,
	projectRepositories: ReadonlyMap<string, ToolRouter> = new Map(),
	delegateRuntime?: DelegateRuntime,
	coding?: { workspaces: CodingWorkspaces; tests: CodingTests },
) {
	const scheduler = new Scheduler(":memory:", inbox);
	const trajectories = new TrajectoryStore(":memory:");
	const evolution = new EvolutionEngine(":memory:", trajectories);
	const policyEvolution = tools === undefined || evaluateContext === undefined ? undefined :
		new PolicyEvolution(evolution, trajectories, memory, () => tools, evaluateContext);
	const dailyIntelligenceStore = new DailyIntelligenceStore(":memory:");
	const execute = createWorkflow(sessions, memory, trajectories, evolution, tools, calendar === undefined
		? undefined
		: { target: calendar.target, receipt: (sessionId) => inbox.approvals.receipt(sessionId) }, memoryCapture, projectRepositories,
		delegateRuntime, coding?.workspaces, coding?.tests, inbox.checkpoints, inbox.codingRuns, inbox.codingTasks);
	const contextEvolution = tools === undefined || evaluateContext === undefined
		? undefined : new JavaContextEvolution(evolution, trajectories, memory, () => tools, evaluateContext);
	const server = createGateway(
		{ sessions, memory, inbox, scheduler, trajectories, evolution, execute, bilibiliBrowser, dailyIntelligenceStore, contextEvolution,
			policyEvolution, codingWorkspaces: coding?.workspaces, codingTests: coding?.tests }, TOKEN,
	)
		.listen(0, "127.0.0.1");
	await once(server, "listening");
	const memoryWorker = memoryCapture?.start();
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	return {
		base: `http://127.0.0.1:${address.port}`,
		inbox,
		scheduler,
		dailyIntelligenceStore,
		trajectories,
		execute,
		close: async () => {
			const closed = once(server, "close");
			server.close();
			await closed;
			await memoryWorker?.close();
			await memoryCapture?.drain();
			evolution.close();
		dailyIntelligenceStore.close();
			trajectories.close();
			scheduler.close();
			inbox.close();
			sessions.close();
			memory.close();
		},
	};
}

test("coding tools prepare an approved test and publish a workspace commit through the gateway", async () => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-coding-route-"));
	const file = "src/main/java/example/Counter.java";
	await mkdir(join(dir, "source", "src", "main", "java", "example"), { recursive: true });
	await writeFile(join(dir, "source", file), "class Counter { int count() { return 1; } }\n");
	const workspaces = new CodingWorkspaces(join(dir, "workspaces"), new Map([["shortlink", join(dir, "source")]]));
	const memory = new MemoryEngine(":memory:");
	const capture = new MemoryCapture(memory.extractionJobs, memory.rawMemories, memory.candidates, async (message) => {
		const input = JSON.parse(message) as { taskKind: string; sources: { label: string; text: string }[] };
		assert.equal(input.taskKind, "repo-coding");
		const sourceIndex = input.sources.findIndex(({ label }) => label === "本轮回答");
		assert.notEqual(sourceIndex, -1);
		return JSON.stringify([{
			kind: "episodic", title: "计数修复测试待审批", content: "计数修复已提交测试审批。", sourceIndex,
			quote: '"status":"pending"',
		}]);
	});
	let called = 0;
	const tests = new CodingTests(":memory:", join(dir, "test-snapshots"), {
		reconcile: async () => {},
		run: async () => { called++; return { kind: "passed", count: 1 }; },
	});
	const sessions = new SessionManager(":memory:", async (_id, _message, _context, tools) => {
		assert.ok(tools);
		const preview = await tools.invoke(CODING_PATCH_PREVIEW, { path: file, before: "return 1", after: "return 2" });
		assert.ifError(preview.isError);
		assert.ifError((await tools.invoke(CODING_PATCH_APPLY, JSON.parse(preview.text))).isError);
		const receipt = await tools.invoke(CODING_TEST_REQUEST, { module: "demo", test: "CounterTest" });
		assert.ifError(receipt.isError);
		return receipt.text;
	});
	const running = await start(sessions, memory, undefined, undefined, undefined, undefined, capture, undefined, undefined, undefined,
		{ workspaces, tests });
	try {
		const turn = await post(running.base, `/v1/sessions/${sessions.create()}/messages`, {
			taskKind: "repo-coding", projectId: "shortlink", message: "修复计数并申请测试",
		});
		assert.equal(turn.status, 200);
		await capture.drain();
		assert.deepEqual(memory.candidates.pending().map(({ draft }) => [draft.kind, draft.taskKind]), [["episodic", "repo-coding"]]);
		const { workspace, reply } = await turn.json() as { workspace: { id: string }; reply: string };
		const { id, digest } = JSON.parse(reply) as { id: string; digest: string };
		const base = `/v1/coding-workspaces/${workspace.id}`;
		const headers = { authorization: `Bearer ${TOKEN}` };
		assert.match(await (await fetch(running.base + base, { headers })).text(), /return 2/);
		assert.equal((await fetch(`${running.base}${base}/tests/${id}/approve`, { method: "POST" })).status, 401);
		assert.equal(called, 0);
		assert.equal((await post(running.base, `${base}/tests/${id}/approve`, { digest })).status, 200);
		assert.equal(called, 1);
		assert.equal((await post(running.base, `${base}/commit`, { testId: id, message: "修复计数" })).status, 201);
	} finally {
		await running.close();
		tests.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("parks a calendar event, resumes its approved action after reopening, and uses one transaction ID", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-calendar-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const sessionsPath = join(dir, "sessions.sqlite");
	const inboxPath = join(dir, "inbox.sqlite");
	const target = { id: "calendar-1", label: "测试日历" };
	const draft = { title: "面试", start: "2027-01-08T15:00", end: "2027-01-08T16:00" };
	const calls: Array<{ action: CalendarAction; id: string }> = [];
	const calendar: CalendarConnector = {
		target,
		execute: async (action, id) => { calls.push({ action, id }); },
	};
	const open = async () => {
		const sessions = new SessionManager(sessionsPath, async (_sessionId, _message, _context, tools) => {
			if (tools !== undefined) {
				assert.deepEqual(tools.names, [CALENDAR_REQUEST]);
				assert.equal((await tools.invoke(CALENDAR_REQUEST, { ...draft, start: "2027-02-30T15:00" })).isError, true);
				assert.equal((await tools.invoke(CALENDAR_REQUEST, draft)).isError, undefined);
				assert.equal((await tools.invoke(CALENDAR_REQUEST, { ...draft, title: "第二条" })).isError, true);
			}
			return "done";
		});
		return { sessions, running: await start(sessions, undefined, undefined, new EventInbox(inboxPath), calendar) };
	};
	const first = await open();
	const firstWorker = startWorker(first.running.inbox, first.running.execute, calendar, async () => "");
	let approval: Approval | undefined;
	let event: PersonalEvent;
	try {
		const sessionId = first.sessions.create();
		const submitted = await post(first.running.base, "/v1/events", {
			sessionId, sourceId: "calendar-scheduled", taskKind: "calendar", message: "登记面试",
		});
		event = await submitted.json() as PersonalEvent;
		for (let attempt = 0; attempt < 25; attempt++) {
			[approval] = first.running.inbox.approvals.recent();
			if (approval !== undefined) break;
			await sleep(50);
		}
		assert.ok(approval);
		assert.equal(approval.status, "pending");
		assert.equal(first.running.inbox.get(event.id)?.status, "awaiting_approval");
		assert.deepEqual(calls, []);
		const other = await post(first.running.base, `/v1/sessions/${first.sessions.create()}/messages`, { message: "继续其他任务" });
		assert.equal(other.status, 200);
	} finally {
		await firstWorker.close();
		await first.running.close();
	}
	const second = await open();
	const secondWorker = startWorker(second.running.inbox, second.running.execute, calendar, async () => "");
	try {
		const decide = () => fetch(`${second.running.base}/v1/approvals/${approval.id}`, {
			method: "PUT",
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
			body: JSON.stringify({ decision: "approve" }),
		});
		assert.equal((await decide()).status, 200);
		assert.equal((await decide()).status, 200);
		for (let attempt = 0; attempt < 25; attempt++) {
			if (second.running.inbox.get(event.id)?.status === "completed") break;
			await sleep(50);
		}
		assert.equal(second.running.inbox.get(event.id)?.status, "completed");
		assert.deepEqual(calls, [{ action: { target, draft }, id: approval.id }]);
		assert.match(second.running.inbox.approvals.receipt(approval.sessionId) ?? "", /已创建日程/);
	} finally {
		await secondWorker.close();
		await second.running.close();
	}
});

test("acknowledges an event before execution and deduplicates a repeated source event", async () => {
	const messages: string[] = [];
	const sessions = new SessionManager(":memory:", async (_sessionId, message) => {
		messages.push(message);
		return "answer";
	});
	const running = await start(sessions);
	let worker: ReturnType<typeof startWorker> | undefined;
	try {
		const sessionId = sessions.create();
		const input = { sessionId, sourceId: "manual-01", message: "analyse" };
		const accepted = await post(running.base, "/v1/events", input);
		assert.equal(accepted.status, 202);
		const initial = (await accepted.json()) as PersonalEvent;
		assert.equal(initial.status, "queued");
		assert.deepEqual(messages, []);
		const duplicate = await post(running.base, "/v1/events", { ...input, message: "duplicate" });
		assert.deepEqual(await duplicate.json(), initial);
		worker = startWorker(running.inbox, running.execute, undefined, async () => "");
		const uri = `${running.base}/v1/events/${initial.id}`;
		let result = initial;
		for (let attempt = 0; result.status !== "completed" && attempt < 20; attempt++) {
			const response = await fetch(uri, { headers: { authorization: `Bearer ${TOKEN}` } });
			assert.equal(response.status, 200);
			result = (await response.json()) as PersonalEvent;
			if (result.status !== "completed") await sleep(50);
		}
		assert.deepEqual(result, { id: initial.id, status: "completed", attempts: 1, reply: "answer", error: null });
		assert.deepEqual(messages, ["analyse"]);
	} finally {
		await worker?.close();
		await running.close();
	}
});

test("exposes the persisted Repo Coding run and workspace identity", async () => {
	const sessions = new SessionManager(":memory:", async () => "unused");
	const running = await start(sessions);
	try {
		const accepted = await post(running.base, "/v1/events", {
			sessionId: sessions.create(), sourceId: "coding-run-01", taskKind: "repo-coding", projectId: "shortlink", message: "修复回归",
		});
		assert.equal(accepted.status, 202);
		const event = await accepted.json() as PersonalEvent;
		assert.ok(event.codingRun);
		const response = await fetch(`${running.base}/v1/coding-runs/${event.codingRun.runId}`, {
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		assert.equal(response.status, 200);
		const run = await response.json() as { eventId: string; runId: string; workspaceId: string; status: string };
		assert.equal(run.eventId, event.id);
		assert.equal(run.runId, event.codingRun.runId);
		assert.equal(run.workspaceId, event.codingRun.workspaceId);
		assert.equal(run.status, "queued");
	} finally {
		await running.close();
	}
});

test("test approval endpoint resumes the waiting Repo Coding event", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-coding-resume-route-"));
	const source = join(dir, "source");
	const file = "module/src/main/java/example/Counter.java";
	await mkdir(join(source, "module/src/main/java/example"), { recursive: true });
	await writeFile(join(source, file), "class Counter { int count() { return 2; } }\n");
	const inbox = new EventInbox(join(dir, "inbox.sqlite"));
	const workspaces = new CodingWorkspaces(join(dir, "workspaces"), new Map([["shortlink", source]]));
	let sandboxRunId: string | undefined;
	const tests = new CodingTests(join(dir, "tests.sqlite"), join(dir, "test-snapshots"), {
		reconcile: async () => {},
		run: async (_workspace, _selection, sandbox) => {
			sandboxRunId = sandbox.runId;
			return { kind: "passed", count: 1 };
		},
	});
	let running: Awaited<ReturnType<typeof start>> | undefined;
	context.after(async () => {
		tests.close();
		if (running !== undefined) await running.close();
		else inbox.close();
		await rm(dir, { recursive: true, force: true });
	});
	const sessions = new SessionManager(":memory:", async () => "unused");
	const sessionId = sessions.create();
	const event = inbox.enqueue("coding-route-approval", sessionId, {
		taskKind: "repo-coding", projectId: "shortlink", message: "审查计数修复", sourcePaths: [],
	}, 100);
	const run = inbox.codingRuns.byEvent(event.id);
	assert.ok(run);
	const claim = inbox.claim(100, 100);
	assert.ok(claim);
	const workspace = await workspaces.checkout("shortlink", run.workspaceId);
	assert.ok(workspace);
	inbox.codingRuns.setWorkspace(event.id, claim.lease, workspace.reference, 101);
	const receipt = await tests.request(workspace, { module: "demo", test: "CounterTest" });
	const plan = [
		{ id: "code", role: "code" as const, objective: "检查现有代码", dependsOn: [] },
		{ id: "test", role: "test" as const, objective: "运行回归测试", dependsOn: ["code"] },
		{ id: "review", role: "review" as const, objective: "复核变更", dependsOn: ["test"] },
	];
	inbox.codingTasks.savePlan(event.id, claim.lease, run.runId, 1, "initial", await workspace.digest(), plan, 102);
	inbox.codingTasks.startStep(event.id, claim.lease, run.runId, 1, "code", await workspace.digest(), 103);
	inbox.codingTasks.finishStep(event.id, claim.lease, run.runId, 1, "code", "completed", { kind: "completed" }, 104);
	inbox.codingTasks.startStep(event.id, claim.lease, run.runId, 1, "test", await workspace.digest(), 105);
	inbox.awaitCodingTest(claim, {
		runId: run.runId, workspaceId: run.workspaceId, revision: 1, stepId: "test", testId: receipt.id,
		digest: receipt.digest, selection: receipt.selection,
	}, 106);
	running = await start(sessions, undefined, undefined, inbox, undefined, undefined, undefined, undefined, undefined, undefined,
		{ workspaces, tests });
	const response = await post(running.base,
		`/v1/coding-workspaces/${run.workspaceId}/tests/${receipt.id}/approve`, { digest: receipt.digest });
	assert.equal(response.status, 200);
	assert.equal(((await response.json()) as { status: string }).status, "passed");
	assert.equal(sandboxRunId, run.runId);
	assert.equal(inbox.get(event.id)?.status, "queued");
	assert.equal(inbox.codingRuns.get(run.runId)?.status, "queued");
	assert.equal(inbox.codingTasks.latest(run.runId)?.steps[1]?.status, "completed");
});

test("manually starts one daily report per Beijing date and delivers it through Outbox", async () => {
	const sessions = new SessionManager(":memory:", async () => "unexpected regular turn");
	const running = await start(sessions);
	const worker = startWorker(running.inbox, running.execute, undefined, async (date) => `日报 ${date}`);
	try {
		const firstResponse = await post(running.base, "/v1/daily-intelligence/run");
		assert.equal(firstResponse.status, 202);
		const first = await firstResponse.json() as PersonalEvent;
		const duplicate = await post(running.base, "/v1/daily-intelligence/run");
		assert.deepEqual(await duplicate.json(), first);
		for (let attempt = 0; attempt < 20; attempt++) {
			if (running.inbox.get(first.id)?.status === "completed") break;
			await sleep(50);
		}
		assert.equal(running.inbox.get(first.id)?.status, "completed");
		assert.equal(running.inbox.notifications.pending(10).length, 1);
		assert.match(running.inbox.notifications.pending(10)[0].message, /^日报 \d{4}-\d{2}-\d{2}$/);
	} finally {
		await worker.close();
		await running.close();
	}
});

test("configures the video threshold and serves full daily report history", async () => {
	const sessions = new SessionManager(":memory:", async () => "unused");
	const running = await start(sessions);
	try {
		const settingsUrl = `${running.base}/v1/daily-intelligence/settings`;
		const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
		assert.deepEqual(await (await fetch(settingsUrl, { headers })).json(), { threshold: 80 });
		assert.equal((await fetch(settingsUrl, { method: "PUT", headers, body: JSON.stringify({ threshold: 101 }) })).status, 400);
		assert.deepEqual(await (await fetch(settingsUrl, { method: "PUT", headers, body: JSON.stringify({ threshold: 85 }) })).json(), { threshold: 85 });
		assert.deepEqual(await (await fetch(settingsUrl, { headers })).json(), { threshold: 85 });
		running.dailyIntelligenceStore.save({
			date: "2026-12-04",
			generatedAt: 1_796_428_800_000,
			threshold: 85,
			github: { kind: "empty", reason: "没有合适项目。" },
			bilibili: { kind: "empty", reason: "没有合适视频。" },
		});
		const history = await fetch(`${running.base}/v1/daily-intelligence/reports?limit=1`, { headers });
		assert.equal(history.status, 200);
		const historyBody = await history.json() as { reports: { date: string; generatedAt: number; text: string }[] };
		assert.deepEqual(historyBody.reports.map((report) => report.date), ["2026-12-04"]);
		assert.match(historyBody.reports[0]?.text ?? "", /GitHub 项目/);
		const detail = await fetch(`${running.base}/v1/daily-intelligence/reports/2026-12-04`, { headers });
		assert.equal(detail.status, 200);
		const detailBody = await detail.json() as { report: DailyIntelligenceReport; text: string };
		assert.equal(detailBody.report.threshold, 85);
		assert.match(detailBody.text, /B 站视频/);
		assert.equal((await fetch(`${running.base}/v1/daily-intelligence/reports/2026-12-03`, { headers })).status, 404);
	} finally {
		await running.close();
	}
});

test("opens the Bilibili login window and exposes only a boolean session status", async () => {
	let opened = 0;
	const bilibili: BilibiliBrowserClient = {
		search: async () => ({ kind: "empty" }),
		openLogin: async () => { opened++; },
		isLoggedIn: async () => true,
		close: async () => {},
	};
	const sessions = new SessionManager(":memory:", async () => "unused");
	const running = await start(sessions, undefined, undefined, undefined, undefined, bilibili);
	try {
		assert.equal((await fetch(`${running.base}/v1/daily-intelligence/bilibili/login`, { method: "POST" })).status, 401);
		const login = await post(running.base, "/v1/daily-intelligence/bilibili/login");
		assert.equal(login.status, 202);
		assert.deepEqual(await login.json(), { loginWindowOpened: true });
		assert.equal(opened, 1);
		const status = await fetch(`${running.base}/v1/daily-intelligence/bilibili/session`, {
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		const statusBody = await status.text();
		assert.deepEqual(JSON.parse(statusBody), { loggedIn: true });
		assert.doesNotMatch(statusBody, /SESSDATA|cookie/i);
	} finally {
		await running.close();
	}
});

test("schedules an authenticated timer and exposes its event after firing", async () => {
	const sessions = new SessionManager(":memory:", async () => "answer");
	const running = await start(sessions);
	try {
		const input = { sessionId: sessions.create(), dueAt: 400, message: "reminder" };
		const accepted = await post(running.base, "/v1/timers", input);
		assert.equal(accepted.status, 201);
		const timer = (await accepted.json()) as Schedule;
		assert.equal(timer.status, "scheduled");
		assert.equal((await post(running.base, "/v1/timers", { ...input, repeatMs: 0 })).status, 400);
		assert.equal(running.scheduler.tick(399), 0);
		assert.equal(running.scheduler.tick(400), 1);
		const response = await fetch(`${running.base}/v1/timers/${timer.id}`, { headers: { authorization: `Bearer ${TOKEN}` } });
		const scheduled = (await response.json()) as Schedule;
		assert.equal(scheduled.status, "fired");
		assert.ok(scheduled.lastEventId);
		assert.equal(running.inbox.get(scheduled.lastEventId)?.status, "queued");
	} finally {
		await running.close();
	}
});

test("stores metadata and explicit feedback without storing the prompt or answer", async () => {
	const sessions = new SessionManager(":memory:", async () => "private answer");
	const running = await start(sessions);
	try {
		const sessionId = sessions.create();
		const result = await post(running.base, `/v1/sessions/${sessionId}/messages`, { message: "private prompt", taskKind: "java-research" });
		const { traceId } = (await result.json()) as { traceId: string };
		const feedbackUri = `${running.base}/v1/trajectories/${traceId}/feedback`;
		const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
		const invalid = await fetch(feedbackUri, { method: "PUT", headers, body: JSON.stringify({ unexpected: true }) });
		assert.equal(invalid.status, 400);
		const feedback = { architectureFirst: true, conciseCode: false };
		const accepted = await fetch(feedbackUri, { method: "PUT", headers, body: JSON.stringify(feedback) });
		assert.equal(accepted.status, 200);
		const resultList = await fetch(`${running.base}/v1/trajectories`, { headers });
		const contents = await resultList.text();
		assert.doesNotMatch(contents, /private prompt|private answer/);
		const { trajectories } = JSON.parse(contents) as { trajectories: Trajectory[] };
		assert.equal(trajectories[0].id, traceId);
		assert.equal(trajectories[0].outcome, "completed");
		assert.equal(trajectories[0].sessionId, sessionId);
		assert.equal(trajectories[0].taskKind, "java-research");
		assert.deepEqual(trajectories[0].feedback, feedback);
	} finally {
		await running.close();
	}
});

test("uses project memories across sessions and records only their IDs and versions", async () => {
	const contexts: (string | undefined)[] = [];
	const sessions = new SessionManager(":memory:", async (_id, _message, prompt) => {
		contexts.push(prompt);
		return "done";
	});
	const running = await start(sessions);
	const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	try {
		const draft = {
			kind: "episodic", projectId: "store-backend", taskKind: "java-research",
			title: "订单", content: "已读入口，下一步看库存。", source: "OrderController.java @ 4ce42",
		};
		assert.equal((await post(running.base, "/v1/memories", { ...draft, projectId: null })).status, 400);
		const created = await post(running.base, "/v1/memories", draft);
		assert.equal(created.status, 201);
		const { id, version } = await created.json() as { id: string; version: number };
		const prompt = (projectId: string, taskKind = "java-research") => post(
			running.base, `/v1/sessions/${sessions.create()}/messages`, { projectId, taskKind, message: "继续看订单" },
		);
		assert.equal((await prompt("store-backend")).status, 200);
		assert.match(contexts.at(-1) ?? "", /已读入口，下一步看库存/);
		assert.match(contexts.at(-1) ?? "", new RegExp(`"id":"${id}","version":${version}`));
		assert.doesNotMatch(contexts.at(-1) ?? "", /OrderController\.java @ 4ce42/);
		assert.deepEqual(running.trajectories.recent(1)[0].memoryReferences, [{ id, version }]);
		const linked = `/v1/sessions/${sessions.create()}/messages`;
		assert.equal((await post(running.base, linked, { projectId: "store-backend", message: "这就是当前项目" })).status, 200);
		assert.equal((await post(running.base, linked, { projectId: "other-project", message: "换项目" })).status, 409);
		assert.equal((await post(running.base, linked, { taskKind: "java-research", message: "续接项目" })).status, 200);
		assert.doesNotMatch(contexts.at(-1) ?? "", /已读入口/);
		assert.equal((await prompt("another-project")).status, 200);
		assert.doesNotMatch(contexts.at(-1) ?? "", /已读入口/);
		assert.equal((await prompt("store-backend", "conversation")).status, 200);
		assert.match(contexts.at(-1) ?? "", /已读入口，下一步看库存/);
		const firstTrace = running.trajectories.recent(1)[0];
		assert.deepEqual(firstTrace.memoryReferences, [{ id, version }]);
		const contextStep = firstTrace.run?.steps.find((step) => step.kind === "context");
		assert.equal(contextStep?.kind, "context");
		if (contextStep?.kind !== "context") assert.fail();
		assert.equal(contextStep.retrieval?.level, "L3");
		assert.equal(contextStep.retrieval?.disposition, "cache_miss");
		assert.equal(contextStep.retrieval?.selectedCount, 1);
		assert.ok((contextStep.retrieval?.elapsedMs ?? -1) >= 0);
		assert.doesNotMatch(JSON.stringify(contextStep.retrieval), /继续看订单/);
		assert.deepEqual(contextStep.packet?.blocks.map(({ kind }) => kind), ["system_policy", "user_request", "memories"]);
		assert.doesNotMatch(JSON.stringify(contextStep.packet), /已读入口，下一步看库存/);

		const route = `${running.base}/v1/memories/${id}`;
		const update = () => fetch(route, {
			method: "PUT", headers, body: JSON.stringify({
				...draft, version, content: "库存已分析完毕。", reason: "修正订单任务状态",
			}),
		});
		assert.equal((await update()).status, 200);
		assert.equal((await update()).status, 409);
		const history = await fetch(`${route}/revisions`, { headers });
		assert.equal(history.status, 200);
		const revisions = await history.json() as { revisions: { version: number; content: string; reason: string }[] };
		assert.deepEqual(revisions.revisions.map(({ version: entryVersion, content, reason }) => [entryVersion, content, reason]), [
			[1, "已读入口，下一步看库存。", "用户创建"],
			[2, "库存已分析完毕。", "修正订单任务状态"],
		]);
		assert.equal((await prompt("store-backend")).status, 200);
		assert.match(contexts.at(-1) ?? "", /库存已分析完毕/);
		assert.deepEqual(running.trajectories.recent(1)[0].memoryReferences, [{ id, version: version + 1 }]);
		assert.equal((await fetch(route, { method: "DELETE", headers })).status, 200);
		assert.equal((await fetch(`${route}/revisions`, { headers })).status, 404);
		assert.equal((await prompt("store-backend")).status, 200);
		assert.doesNotMatch(contexts.at(-1) ?? "", /库存/);
		assert.deepEqual(running.trajectories.recent(1)[0].memoryReferences, []);
	} finally {
		await running.close();
	}
});

test("serves a cached memory summary for a project and task scope", async () => {
	const sessions = new SessionManager(":memory:", async () => "done");
	const memory = new MemoryEngine(":memory:");
	const running = await start(sessions, memory);
	const headers = { authorization: "Bearer " + TOKEN, "content-type": "application/json" };
	try {
		for (const draft of [
			{ kind: "profile", title: "回答偏好", content: "先给结论。" },
			{ kind: "semantic", projectId: "shortlink", title: "缓存事实", content: "Redis TTL 为 60 秒。" },
			{ kind: "semantic", projectId: "shortlink", taskKind: "java-research", title: "Java 事实", content: "使用 Spring。" },
		]) {
			assert.equal((await post(running.base, "/v1/memories", draft)).status, 201);
		}
		const response = await fetch(
			running.base + "/v1/memory-summary?projectId=shortlink&taskKind=repo-research", { headers },
		);
		assert.equal(response.status, 200);
		const { summary } = await response.json() as { summary: { totalCount: number; text: string } };
		assert.equal(summary.totalCount, 2);
		assert.match(summary.text, /回答偏好/);
		assert.match(summary.text, /缓存事实/);
		assert.doesNotMatch(summary.text, /Java 事实/);
		assert.equal((await fetch(running.base + "/v1/memory-summary?taskKind=unknown", { headers })).status, 400);
	} finally {
		await running.close();
	}
});

test("exposes per-version memory retrieval and review counts", async () => {
	const sessions = new SessionManager(":memory:", async () => "done");
	const memory = new MemoryEngine(":memory:");
	const running = await start(sessions, memory);
	const headers = { authorization: "Bearer " + TOKEN, "content-type": "application/json" };
	try {
		const created = await post(running.base, "/v1/memories", {
			kind: "profile", title: "回答偏好", content: "先给结论。",
		});
		assert.equal(created.status, 201);
		const entry = await created.json() as { id: string; version: number };
		assert.equal((await post(running.base, `/v1/sessions/${sessions.create()}/messages`, {
			taskKind: "conversation", message: "我的偏好是什么",
		})).status, 200);
		const trace = running.trajectories.recent(1)[0];
		assert.deepEqual(trace.memoryReferences, [{ id: entry.id, version: entry.version }]);
		assert.ok(running.trajectories.review(trace.id, {
			outcome: "needs_correction", missingEvidence: true, corrections: 1,
		}));
		assert.equal(await fetch(running.base + `/v1/memories/${entry.id}`, {
			method: "PUT",
			headers,
			body: JSON.stringify({
				kind: "profile", title: "回答偏好", content: "先给简明结论。", source: "",
				version: entry.version, reason: "收窄偏好描述",
			}),
		}).then(({ status }) => status), 200);
		assert.equal((await post(running.base, `/v1/sessions/${sessions.create()}/messages`, {
			taskKind: "conversation", message: "我的偏好是什么",
		})).status, 200);
		const updatedTrace = running.trajectories.recent(1)[0];
		assert.deepEqual(updatedTrace.memoryReferences, [{ id: entry.id, version: entry.version + 1 }]);
		assert.ok(running.trajectories.review(updatedTrace.id, {
			outcome: "accepted", missingEvidence: false, corrections: 0,
		}));

		const response = await fetch(running.base + "/v1/memory-usage", { headers });
		assert.equal(response.status, 200);
		const result = await response.json() as { usage: {
			memoryId: string; version: number; retrievalCount: number; reviewedCount: number;
			acceptedCount: number; needsCorrectionCount: number; missingEvidenceCount: number; correctionCount: number;
			lastUsedAt: number;
		}[] };
		assert.deepEqual(result.usage.map(({ version }) => version).toSorted(), [entry.version, entry.version + 1]);
		assert.deepEqual(result.usage.find(({ version }) => version === entry.version), {
			memoryId: entry.id, version: entry.version, retrievalCount: 1, reviewedCount: 1,
			acceptedCount: 0, needsCorrectionCount: 1, missingEvidenceCount: 1, correctionCount: 1,
			lastUsedAt: trace.startedAt,
		});
		assert.deepEqual(result.usage.find(({ version }) => version === entry.version + 1), {
			memoryId: entry.id, version: entry.version + 1, retrievalCount: 1, reviewedCount: 1,
			acceptedCount: 1, needsCorrectionCount: 0, missingEvidenceCount: 0, correctionCount: 0,
			lastUsedAt: updatedTrace.startedAt,
		});
		assert.equal((await fetch(running.base + "/v1/memory-usage?limit=0", { headers })).status, 400);
		assert.equal((await fetch(running.base + "/v1/memory-usage?limit=1001", { headers })).status, 400);
	} finally {
		await running.close();
	}
});

test("reviews sourced memory after restart and reuses only accepted suggestions in the same project", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-memory-capture-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const repo = join(dir, "repo");
	await mkdir(repo);
	const source = "class Cache { int ttlSeconds = 60; }";
	await writeFile(join(repo, "Cache.java"), source);
	await workspaceGit(repo, ["init", "--template="]);
	await workspaceGit(repo, ["add", "--", "Cache.java"]);
	await workspaceGit(repo, ["commit", "--no-gpg-sign", "-m", "保存测试源码版本"]);
	const database = join(dir, "memory.sqlite");
	const tools = new ToolRouter(await realpath(repo));
	const sourceRevision = (await tools.snapshot())?.revision;
	assert.ok(sourceRevision);
	const quote = "int ttlSeconds = 60;";
	const preference = "以后先讲缓存架构";
	const extract = Promise.withResolvers<string>();
	const prompts: (string | undefined)[] = [];
	let extractionCount = 0;
	const open = async () => {
		const memory = new MemoryEngine(database);
		const capture = new MemoryCapture(memory.extractionJobs, memory.rawMemories, memory.candidates, async (message, systemContext) => {
			assert.match(systemContext, /episodic/);
			assert.doesNotMatch(systemContext, /task_progress/);
			const { sources, rolloutSummary } = JSON.parse(message) as {
				sources: { label: string; text: string }[]; rolloutSummary: MemoryRolloutSummary;
			};
			assert.equal(rolloutSummary.taskKind, "java-research");
			assert.equal(rolloutSummary.outcome, "completed");
			assert.doesNotMatch(JSON.stringify(rolloutSummary), /Cache\.java|ttlSeconds/);
			extractionCount++;
			if (sources[0].text !== preference) return "[]";
			assert.equal(sources[2].label, "Cache.java");
			assert.match(sources[2].text, /1: class Cache/);
			return extract.promise;
		});
		const sessions = new SessionManager(":memory:", async (_sessionId, message, instructions, currentTools) => {
			prompts.push(instructions);
			if (message === preference) {
				assert.ok(currentTools);
				await currentTools.invoke(JAVA_READ, { path: "Cache.java", startLine: 1, endLine: 1 });
			}
			return "缓存分析完成";
		});
		const running = await start(sessions, memory, tools, undefined, undefined, undefined, capture);
		const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
		const candidateUrl = `${running.base}/v1/memory-candidates`;
		return {
			...running,
			memory, capture, candidateUrl,
			send: (projectId: string, message: string, taskKind = "java-research") => post(
				running.base, `/v1/sessions/${sessions.create()}/messages`, { projectId, message, taskKind },
			),
			pending: async () => ((await (await fetch(candidateUrl, { headers })).json()) as { candidates: MemoryCandidate[] }).candidates,
			decide: (id: string, decision: string) => fetch(`${candidateUrl}/${id}`, {
				method: "PUT", headers, body: JSON.stringify({ decision }),
			}),
		};
	};
	const first = await open();
	let traceId: string;
	try {
		assert.equal((await fetch(first.candidateUrl)).status, 401);
		const response = await first.send("shortlink", preference);
		assert.equal(response.status, 200);
		({ traceId } = await response.json() as { traceId: string });
		assert.equal(extractionCount, 1);
		assert.deepEqual(await first.pending(), []);
		extract.resolve(JSON.stringify([
			{ kind: "semantic", title: "缓存 TTL", content: "缓存默认 60 秒。", sourceIndex: 2, quote },
			{ kind: "semantic", title: "虚构来源", content: "缓存默认 9 秒。", sourceIndex: 2, quote: "int ttlSeconds = 9;" },
			{ kind: "profile", title: "分析顺序", content: preference, sourceIndex: 0, quote: preference },
		]));
		await first.capture.drain();
		assert.deepEqual((await first.pending()).map(({ draft }) => draft.kind).sort(), ["profile", "semantic"]);
		assert.deepEqual(first.memory.longTerm.recent(), []);
	} finally {
		extract.resolve("[]");
		await first.close();
	}
	const second = await open();
	try {
		const [dismiss, fact] = await second.pending();
		assert.equal(fact.traceId, traceId);
		assert.deepEqual(fact.evidence, { kind: "source", label: "Cache.java", quote, sourceRevision });
		assert.equal((await second.decide(fact.id, "invalid")).status, 400);
		assert.equal((await second.decide(dismiss.id, "reject")).status, 200);
		const approved = await second.decide(fact.id, "approve");
		assert.equal(approved.status, 200);
		const { memoryId } = await approved.json() as MemoryCandidate;
		assert.ok(memoryId);
		const acceptedMemory = second.memory.longTerm.recent()[0];
		assert.equal(acceptedMemory.sourceRevision, sourceRevision);
		assert.equal(acceptedMemory.sourceQuote, quote);
		assert.equal(((await (await second.decide(fact.id, "approve")).json()) as MemoryCandidate).memoryId, memoryId);
		assert.deepEqual(second.memory.longTerm.recent().map(({ id }) => id), [memoryId]);
		assert.equal((await second.send("shortlink", preference)).status, 200);
		await second.capture.drain();
		assert.match(prompts.at(-1) ?? "", /缓存默认 60 秒/);
		assert.doesNotMatch(prompts.at(-1) ?? "", /以后先讲缓存架构/);
		assert.deepEqual(second.trajectories.recent(1)[0].memoryReferences, [{ id: memoryId, version: 1 }]);
		assert.deepEqual(await second.pending(), []);
		assert.equal((await second.send("another-project", "继续分析")).status, 200);
		assert.doesNotMatch(prompts.at(-1) ?? "", /缓存默认 60 秒/);
		assert.equal((await second.send("shortlink", "聊一聊", "conversation")).status, 200);
		assert.match(prompts.at(-1) ?? "", /Pi Personal Agent/);
		assert.doesNotMatch(prompts.at(-1) ?? "", /缓存默认 60 秒|以后先讲缓存架构/);
		assert.equal(extractionCount, 3);
	} finally {
		await second.close();
	}
});

test("captures generic repository research evidence with its task kind", async (context) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-generic-memory-capture-"));
	context.after(() => rm(directory, { recursive: true, force: true }));
	await writeFile(join(directory, "Cache.ts"), "const ttlSeconds = 60;\n");
	const memory = new MemoryEngine(":memory:");
	const tools = new ToolRouter(await realpath(directory));
	const capture = new MemoryCapture(memory.extractionJobs, memory.rawMemories, memory.candidates, async (message) => {
		const input = JSON.parse(message) as { taskKind: string; sources: { label: string; text: string }[] };
		assert.equal(input.taskKind, "repo-research");
		const sourceIndex = input.sources.findIndex(({ label }) => label === "Cache.ts");
		assert.notEqual(sourceIndex, -1);
		return JSON.stringify([{
			kind: "semantic", title: "缓存 TTL", content: "缓存 TTL 为 60 秒。", sourceIndex, quote: "const ttlSeconds = 60;",
		}]);
	});
	const sessions = new SessionManager(":memory:", async (_sessionId, _message, _context, turnTools) => {
		assert.ok(turnTools);
		const result = await turnTools.invoke(REPO_READ, { path: "Cache.ts", startLine: 1, endLine: 1 });
		assert.equal(result.isError, undefined);
		return "已确认缓存 TTL 为 60 秒。";
	});
	const running = await start(sessions, memory, tools, undefined, undefined, undefined, capture);
	try {
		const result = await post(running.base, `/v1/sessions/${sessions.create()}/messages`, {
			taskKind: "repo-research", projectId: "shortlink-main", message: "分析缓存 TTL", sourcePaths: ["Cache.ts"],
		});
		const responseBody = await result.json() as { reply: string };
		assert.equal(result.status, 200);
		assert.equal(responseBody.reply, "已确认缓存 TTL 为 60 秒。");
		await capture.drain();
		assert.deepEqual(memory.candidates.pending().map(({ draft }) => [draft.kind, draft.taskKind]), [
			["semantic", "repo-research"],
		]);
	} finally {
		await running.close();
	}
});

test("requires approval before a validated profile affects later Java turns", async () => {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const contexts: (string | undefined)[] = [];
	const sessions = new SessionManager(":memory:", async (_sessionId, message, policy) => {
		contexts.push(policy);
		if (message === "in progress") {
			started.resolve();
			await release.promise;
		}
		return "done";
	});
	const running = await start(sessions);
	try {
		for (let index = 0; index < 30; index++) {
			const id = running.trajectories.record({
				sessionId: `training-${index}`, taskKind: "java-research", preferences: null, sourceCount: 3,
				startedAt: index, elapsedMs: 10, outcome: "completed",
			});
			running.trajectories.feedback(id, { architectureFirst: true, traceCalls: true, conciseCode: true, interviewSummary: true });
		}
		const route = `/v1/sessions/${sessions.create()}/messages`;
		const prompt = (message: string) => post(running.base, route, { message, taskKind: "java-research" });
		const pending = prompt("in progress");
		await started.promise;
		const profileRoute = "/v1/evolution/java-research";
		const proposed = await post(running.base, profileRoute);
		const result = await proposed.json() as { kind: string; candidate: { profile: { version: number } } };
		assert.equal(result.kind, "proposed");
		const beforeApproval = await fetch(`${running.base}${profileRoute}`, {
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		assert.equal((await beforeApproval.json() as { active: unknown }).active, null);
		const approved = await fetch(`${running.base}${profileRoute}/candidates/${result.candidate.profile.version}/approve`, {
			method: "PUT",
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		assert.equal(approved.status, 200);
		release.resolve();
		assert.equal((await pending).status, 200);
		assert.doesNotMatch(contexts[0] ?? "", /先用简短架构图/);
		assert.equal(running.trajectories.recent(1)[0].profileSnapshot?.profileVersions.length, 0);
		assert.equal((await prompt("second")).status, 200);
		assert.match(contexts[1] ?? "", /先用简短架构图.*真实调用链.*短代码片段.*面试总结/s);
		const secondTrace = running.trajectories.recent(1)[0];
		assert.equal(secondTrace.profileVersion, result.candidate.profile.version);
		assert.equal(secondTrace.profileSnapshot?.profileVersions[0].version, result.candidate.profile.version);
		assert.equal(secondTrace.profileSnapshot?.config.planning?.javaResearch?.architectureFirst, true);
		const saved = await fetch(`${running.base}/v1/preferences/java-research`, {
			method: "PUT",
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
			body: JSON.stringify({ architectureFirst: false, traceCalls: true, conciseCode: true, interviewSummary: true }),
		});
		assert.equal(saved.status, 200);
		assert.equal((await prompt("explicit override")).status, 200);
		assert.doesNotMatch(contexts.at(-1) ?? "", /先用简短架构图/);
		const deactivated = await fetch(`${running.base}${profileRoute}/active`, {
			method: "PUT",
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
			body: JSON.stringify({ version: null }),
		});
		assert.deepEqual(await deactivated.json(), { active: null });
		assert.equal((await prompt("third")).status, 200);
		assert.doesNotMatch(contexts.at(-1) ?? "", /先用简短架构图/);
	} finally {
		release.resolve();
		await running.close();
	}
});

test("evaluates pinned context variants and deploys only a verified project profile", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-context-eval-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const git = promisify(execFile);
	const opts = { cwd: dir };
	await git("git", ["init", "--quiet"], opts);
	await writeFile(join(dir, "Config.java"), "class Config {\n int ttl = 60;\n String prefix = \"cache:\";\n boolean enabled = true;\n}\n");
	await git("git", ["add", "--", "Config.java"], opts);
	await git("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--no-gpg-sign", "--quiet", "-m", "fixture"], opts);
	const revision = (await git("git", ["rev-parse", "HEAD"], opts)).stdout.trim();
	await writeFile(join(dir, "Config.java"), "class Config { int ttl = 999; }");
	const projectId = "shortlink";
	const questions = [
		{ id: "ttl", message: "缓存 TTL 如何配置？", answerText: "默认 60 秒", line: 2, sourceText: "int ttl = 60;" },
		{ id: "prefix", message: "缓存键前缀是什么？", answerText: "前缀为 cache:", line: 3, sourceText: "prefix = \"cache:\"" },
		{ id: "enabled", message: "缓存默认开启吗？", answerText: "默认开启", line: 4, sourceText: "enabled = true;" },
	];
	const memory = new MemoryEngine(":memory:");
	memory.longTerm.add({
		kind: "semantic", projectId, taskKind: "java-research",
		title: "部署说明", content: "默认 60 秒，前缀为 cache:，默认开启。", source: "Config.java",
		sourceType: "source", sourceRef: "Config.java", sourceQuote: "", sourceRevision: null,
	}, 1, "测试记忆");
	for (let index = 0; index < 6; index++) {
		memory.longTerm.add({
			kind: "profile", projectId, taskKind: "java-research",
			title: `报告偏好 ${index}`, content: "报告使用简短列表。", source: "",
			sourceType: "user", sourceRef: null, sourceQuote: "", sourceRevision: null,
		}, index + 2, "测试记忆");
	}
	let calls = 0;
	let improve = false;
	const evaluate: EvaluationRuntime = async (model, message, instructions, onUsage) => {
		calls++;
		assert.deepEqual(model, { provider: "fixture", model: "fixture-v1" });
		assert.match(message, /int ttl = 60/);
		assert.doesNotMatch(message, /999/);
		const item = questions.find(({ message: question }) => message.startsWith(question));
		assert.ok(item);
		onUsage({ tokens: 50, costUsd: 0.002, costSource: "catalog" });
		if (instructions.includes("优先用本轮源码核对相关项目记忆")) {
			assert.match(instructions, /部署说明/);
			if (!improve) return "引用了错误文件 [Bad.java:1]";
			return `${item.answerText} [Config.java:${item.line}]`;
		}
		return item.answerText;
	};
	const contexts: (string | undefined)[] = [];
	const sessions = new SessionManager(":memory:", async (_id, _message, instructions) => {
		contexts.push(instructions);
		return "完成";
	});
	const running = await start(sessions, memory, new ToolRouter(await realpath(dir)), undefined, undefined, undefined, undefined, evaluate);
	const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	const path = "/v1/evolution/java-context";
	const tasks = questions.map(({ id, message, answerText, line, sourceText }) => ({
		id, message, sources: ["Config.java"], expected: [{ answerText, path: "Config.java", line, sourceText }],
	}));
	const experiment = { projectId, revision, provider: "fixture", model: "fixture-v1", repetitions: 2, tasks };
	const send = (message: string, id = projectId) => post(running.base, `/v1/sessions/${sessions.create()}/messages`, {
		taskKind: "java-research", projectId: id, message,
	});
	const deploy = (decision: string, version: number | null, id = projectId) => fetch(`${running.base}${path}/active`, {
		method: "PUT", headers, body: JSON.stringify({ projectId: id, version, decision }),
	});
	try {
		const invalidRepetitions = await post(running.base, path, { ...experiment, repetitions: 6 });
		assert.equal(invalidRepetitions.status, 400);
		assert.equal((await (await post(running.base, path, experiment)).json() as { kind: string }).kind, "insufficient_evidence");
		for (const message of ["旧任务 A", "旧任务 B", "旧任务 C"]) {
			const { traceId } = await (await send(message)).json() as { traceId: string };
			const review = await fetch(`${running.base}/v1/trajectories/${traceId}/review`, {
				method: "PUT", headers, body: JSON.stringify({ outcome: "needs_correction", missingEvidence: true, corrections: 1 }),
			});
			assert.equal(review.status, 200);
		}
		const overlap = { ...experiment, tasks: [{ ...tasks[0], message: "旧任务 A" }, ...tasks.slice(1)] };
		assert.equal((await (await post(running.base, path, overlap)).json() as { kind: string }).kind, "task_overlap");
		const wrong = { ...experiment, tasks: [{ ...tasks[0], expected: [{ ...tasks[0].expected[0], line: 1 }] }, ...tasks.slice(1)] };
		assert.equal((await (await post(running.base, path, wrong)).json() as { kind: string }).kind, "invalid_evidence");
		assert.equal(calls, 0);
		const result = async () => {
			const response = await post(running.base, path, experiment);
			assert.equal(response.status, 200, await response.clone().text());
			return await response.json() as { kind: string; candidate: ProfileRecord };
		};
		const failed = await result();
		assert.equal(failed.kind, "rejected");
		assert.equal((await deploy("approve", failed.candidate.profile.version)).status, 409);
		improve = true;
		const passed = await result();
		assert.equal(passed.kind, "proposed");
		const version = passed.candidate.profile.version;
		assert.equal(calls, 36);
		assert.equal(passed.candidate.candidate.trainingIds.length, 3);
		const report = passed.candidate.candidate.evaluation.contextExperiment;
		assert.equal(report?.revision, revision);
		assert.equal(report?.repetitions, 2);
		assert.equal(report?.tasks[0].repetitions.length, 2);
		assert.deepEqual(report?.tasks[0].repetitions[0]?.results.map(({ group, success, tokens }) => [group, success, tokens]), [
			["baseline", false, 50], ["memory", false, 50], ["candidate", true, 50],
		]);
		await send("核对资料");
		assert.doesNotMatch(contexts.at(-1) ?? "", /优先用本轮源码/);
		assert.equal((await deploy("approve", version, "another-project")).status, 409);
		assert.equal((await deploy("approve", version)).status, 200);
		await send("核对资料");
		assert.match(contexts.at(-1) ?? "", /优先用本轮源码.*部署说明/s);
		const steps = running.trajectories.recent(1)[0].javaRun?.steps;
		assert.ok(steps?.some((step) => step.kind === "context" && step.memories.some(({ reasons }) => reasons.includes("source_evidence"))));
		await send("核对资料", "another-project");
		assert.doesNotMatch(contexts.at(-1) ?? "", /优先用本轮源码|部署说明/);
		assert.equal((await deploy("rollback", null)).status, 200);
		await send("核对资料");
		assert.doesNotMatch(contexts.at(-1) ?? "", /优先用本轮源码|部署说明/);
	} finally {
		await running.close();
	}
});

test("runs the evaluation subprocess with no session and rejects a different actual model", async () => {
	const run = createPiEvaluationRuntime(fileURLToPath(new URL("./faux-pi.mjs", import.meta.url)), process.cwd());
	const pin = { provider: "fixture", model: "model-v1" };
	const usage: number[] = [];
	assert.equal(await run(pin, "benchmark", "context", ({ tokens }) => usage.push(tokens)), "isolated report");
	assert.deepEqual(usage, [25]);
	await assert.rejects(run(pin, "unexpected model", "context", () => {}), /evaluation_model_not_confirmed/);
});

test("applies a new Profile to context, instructions, tool routing and actual concurrency", async () => {
	const memory = new MemoryEngine(":memory:");
	memory.longTerm.add({
		kind: "semantic", projectId: "shortlink-main", taskKind: "java-research",
		title: "跳转模块", content: "特定参考事实", source: "Link.java:10",
		sourceType: "source", sourceRef: "Link.java:10", sourceQuote: "", sourceRevision: null,
	}, 1, "测试记忆");
	const calls: string[] = [];
	class MockTools extends ToolRouter {
		override async invoke(name: string) {
			calls.push(name);
			await sleep(20);
			return { text: "result" };
		}
	}
	const instructions: (string | undefined)[] = [];
	const sessions = new SessionManager(":memory:", async (_id, _message, context, tools) => {
		instructions.push(context);
		assert.ok(tools);
		await Promise.all([tools.invoke(JAVA_READ, {}), tools.invoke(JAVA_READ, {}), tools.invoke("personal_java_search", {})]);
		return "done";
	});
	const running = await start(sessions, memory, new MockTools(process.cwd()));
	const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	const route = `${running.base}/v1/harness-profiles`;
	const send = () => post(running.base, `/v1/sessions/${sessions.create()}/messages`, {
		projectId: "shortlink-main", taskKind: "java-research", message: "分析跳转模块",
	});
	try {
		assert.equal((await send()).status, 200);
		assert.equal(running.trajectories.recent(1)[0].appliedPolicy?.peakToolConcurrency, 1);
		assert.match(instructions[0] ?? "", /特定参考事实/);
		const scope = { kind: "project", projectId: "shortlink-main" };
		const config = {
			context: { memoryLimit: 0, evidenceOrder: ["call-chain", "architecture"] },
			planning: { mode: "guided", javaResearch: { architectureFirst: true } },
			toolRouting: { allowedTools: [JAVA_READ, CALENDAR_REQUEST], preferredTools: [JAVA_READ], maxCalls: 2 },
			workflow: { execution: "parallel", maxParallel: 2 },
			interaction: { responseDetail: "concise", format: "bullets" },
		};
		const save = () => fetch(route, { method: "PUT", headers, body: JSON.stringify({ scope, version: null, config }) });
		const updated = await save();
		assert.equal(updated.status, 200);
		const { active } = await updated.json() as { active: ProfileRecord };
		assert.equal(active.profile.provenance.source, "user");
		assert.equal((await save()).status, 409);
		calls.length = 0;
		assert.equal((await send()).status, 200);
		assert.deepEqual(calls, [JAVA_READ, JAVA_READ]);
		const trace = running.trajectories.recent(1)[0];
		assert.deepEqual(trace.memoryReferences, []);
		assert.equal(trace.profileSnapshot?.profileVersions[0]?.version, active.profile.version);
		assert.equal(trace.appliedPolicy?.peakToolConcurrency, 2);
		assert.deepEqual(trace.appliedPolicy?.tools, [JAVA_READ]);
		assert.match(instructions[1] ?? "", /调用链 → 架构/);
		assert.match(instructions[1] ?? "", /先列出关键子问题/);
		assert.match(instructions[1] ?? "", /使用项目符号/);
		assert.doesNotMatch(instructions[1] ?? "", /特定参考事实/);
	} finally {
		await running.close();
	}
});

test("applies the Profile input budget to the request and records omitted context blocks", async () => {
	const contexts: (string | undefined)[] = [];
	const sessions = new SessionManager(":memory:", async (_id, message, context) => {
		assert.equal(message, "你好");
		contexts.push(context);
		return "done";
	});
	const running = await start(sessions);
	const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	const route = `${running.base}/v1/harness-profiles`;
	try {
		const saved = await fetch(route, { method: "PUT", headers, body: JSON.stringify({
			scope: { kind: "user" }, version: null,
			config: { context: { maxInputTokens: 2_002, maxOutputTokens: 1, safetyMargin: 1_999 }, interaction: { format: "sections" } },
		}) });
		assert.equal(saved.status, 200);
		const response = await post(running.base, `/v1/sessions/${sessions.create()}/messages`, { taskKind: "conversation", message: "你好" });
		assert.equal(response.status, 200);
		assert.notEqual(contexts[0], undefined);
		const contextStep = running.trajectories.recent(1)[0].run?.steps.find((step) => step.kind === "context");
		assert.equal(contextStep?.kind, "context");
		if (contextStep?.kind !== "context") assert.fail();
		assert.equal(contextStep.packet?.budget?.availableTokens, 2);
		assert.equal(contextStep.packet?.budget?.usedTokens, contextStep.packet?.blocks.reduce((total, block) => total + block.tokenEstimate, 0));
		assert.equal(contextStep.packet?.budget?.overBudget, true);
		assert.equal(contextStep.packet?.compression?.level, "hard");
		assert.deepEqual(contextStep.packet?.budget?.omittedBlocks.map(({ kind }) => kind), ["harness_profile"]);
	} finally {
		await running.close();
	}
});

test("serves independently versioned project Profiles for each task kind", async () => {
	const sessions = new SessionManager(":memory:", async () => "done");
	const running = await start(sessions);
	const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	const route = `${running.base}/v1/harness-profiles`;
	const codingScope = { kind: "project-task", projectId: "shortlink-main", taskKind: "repo-coding" };
	try {
		const saved = await fetch(route, { method: "PUT", headers, body: JSON.stringify({
			scope: codingScope, version: null, config: { planning: { mode: "guided" }, interaction: { format: "sections" } },
		}) });
		assert.equal(saved.status, 200);
		const coding = await fetch(`${route}?kind=project-task&projectId=shortlink-main&taskKind=repo-coding`, { headers });
		assert.equal(coding.status, 200);
		assert.deepEqual((await coding.json() as { active: ProfileRecord }).active.profile.scope, codingScope);
		const research = await fetch(`${route}?kind=project-task&projectId=shortlink-main&taskKind=repo-research`, { headers });
		assert.equal(research.status, 200);
		assert.equal((await research.json() as { active: ProfileRecord | null }).active, null);
		const unknown = await fetch(`${route}?kind=project-task&projectId=shortlink-main&taskKind=unknown`, { headers });
		assert.equal(unknown.status, 400);
	} finally {
		await running.close();
	}
});

test("routes research policy experiments by task kind and keeps unsupported kinds out", async () => {
	const sessions = new SessionManager(":memory:", async () => "done");
	const tools = new ToolRouter(process.cwd());
	const evaluate: EvaluationRuntime = async () => "done";
	const running = await start(sessions, new MemoryEngine(":memory:"), tools, undefined, undefined, undefined, undefined, evaluate);
	const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	try {
		for (const taskKind of ["java-research", "repo-research"]) {
			const response = await fetch(`${running.base}/v1/evolution/task-policy?projectId=shortlink&taskKind=${taskKind}`, { headers });
			assert.equal(response.status, 200);
			assert.equal((await response.json() as { active: unknown }).active, null);
		}
		const unsupported = await fetch(`${running.base}/v1/evolution/task-policy?projectId=shortlink&taskKind=repo-coding`, { headers });
		assert.equal(unsupported.status, 400);
		const invalid = await post(running.base, "/v1/evolution/task-policy", { taskKind: "repo-coding" });
		assert.equal(invalid.status, 400);
		const tasks = [1, 2, 3].map((line) => ({
			id: `held-${line}`, message: `核对配置 ${line}`, sources: ["Config.java"],
			expected: [{ path: "Config.java", line, answerText: `参数 ${line}`, sourceText: `parameter${line}` }],
		}));
		const experiment = await post(running.base, "/v1/evolution/task-policy", {
			taskKind: "java-research", projectId: "shortlink", revision: "a".repeat(40), provider: "mock", model: "pinned", tasks,
		});
		assert.equal(experiment.status, 200);
		assert.deepEqual(await experiment.json(), { kind: "insufficient_evidence", reviewed: 0 });
	} finally {
		await running.close();
	}
});

test("exports a filterable run dataset for Java, Python and non-repository tasks", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-repository-dataset-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const cases = [
		{ projectId: "shortlink-main", caseId: "redirect-chain", path: "Redirect.java", source: "class Redirect { int redirect() { return 302; } }", query: "redirect", reward: 0.9 },
		{ projectId: "AfterSaleFlow-Agent", caseId: "intake-delegation", path: "intake.py", source: "def build_dossier(case): return case.evidence", query: "build_dossier", reward: 0.7 },
	] as const;
	const projects = new Map<string, ToolRouter>();
	for (const item of cases) {
		const root = join(dir, item.projectId);
		await mkdir(root);
		await writeFile(join(root, item.path), item.source);
		await writeFile(join(root, ".env"), "FAKE_TOKEN=hidden");
		await writeFile(join(root, ".gitignore"), ".env\n");
		await workspaceGit(root, ["init", "--template="]);
		await workspaceGit(root, ["add", "--", item.path, ".gitignore"]);
		await workspaceGit(root, ["commit", "--no-gpg-sign", "-m", "保存测试仓库基线"]);
		projects.set(item.projectId, new ToolRouter(await realpath(root)));
	}
	const sessions = new SessionManager(":memory:", async (_session, message, _policy, tools) => {
		const item = cases.find(({ caseId }) => message.startsWith(caseId));
		if (item !== undefined) {
			assert.ok(tools);
			const search = await tools.invoke(REPO_SEARCH, { query: item.query });
			assert.ok(search.text.includes(item.path));
			const read = await tools.invoke(REPO_READ, { path: item.path, startLine: 1, endLine: 1 });
			assert.ok(read.text.includes(item.source));
			assert.equal((await tools.invoke(REPO_READ, { path: ".env", startLine: 1, endLine: 1 })).isError, true);
		}
		return "private answer";
	});
	const running = await start(sessions, undefined, undefined, undefined, undefined, undefined, undefined, undefined, projects);
	const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	try {
		for (const item of cases) {
			const reply = await post(running.base, `/v1/sessions/${sessions.create()}/messages`, {
				taskKind: "repo-research", projectId: item.projectId, caseId: item.caseId, message: `${item.caseId} private prompt`,
				sourcePaths: [item.path],
			});
			assert.equal(reply.status, 200);
			const { traceId } = await reply.json() as { traceId: string };
			const review = await fetch(`${running.base}/v1/trajectories/${traceId}/review`, {
				method: "PUT", headers, body: JSON.stringify({ outcome: "accepted", missingEvidence: false, corrections: 0, reward: item.reward }),
			});
			assert.equal(review.status, 200);
			assert.equal((await fetch(`${running.base}/v1/trajectories/${traceId}/replay`, { headers })).status, 200);
		}
		const chat = await post(running.base, `/v1/sessions/${sessions.create()}/messages`, { message: "ordinary" });
		const chatId = (await chat.json() as { traceId: string }).traceId;
		assert.equal((await fetch(`${running.base}/v1/trajectories/${chatId}/replay`, { headers })).status, 200);
		const dataUrl = `${running.base}/v1/trajectory-dataset`;
		const dataset = await (await fetch(dataUrl, { headers })).text();
		assert.doesNotMatch(dataset, /Redirect\.java|intake\.py|private prompt|private answer|FAKE_TOKEN/);
		const { schemaVersion, runs } = JSON.parse(dataset) as { schemaVersion: number; runs: { projectId: string; reward: number }[] };
		assert.equal(schemaVersion, 2);
		assert.deepEqual(runs.map(({ projectId, reward }) => [projectId, reward]), [["AfterSaleFlow-Agent", 0.7], ["shortlink-main", 0.9]]);
		const filtered = await (await fetch(`${dataUrl}?projectId=shortlink-main&caseId=redirect-chain&minReward=0.8`, { headers })).json() as { runs: unknown[] };
		assert.equal(filtered.runs.length, 1);
		const ordinary = await (await fetch(`${dataUrl}?taskKind=conversation&reviewedOnly=false`, { headers })).json() as { runs: unknown[] };
		assert.equal(ordinary.runs.length, 1);
		const quality = await (await fetch(`${dataUrl}/quality?taskKind=repo-research`, { headers })).json() as { checked: number; ready: number };
		assert.equal(quality.checked, 2);
		assert.equal(quality.ready, 2);
		const download = await fetch(`${dataUrl}/jsonl?projectId=shortlink-main`, { headers });
		assert.match(download.headers.get("content-type") ?? "", /application\/x-ndjson/);
		const lines = (await download.text()).trim();
		assert.equal(lines.split("\n").length, 1);
		assert.doesNotMatch(lines, /shortlink-main|Redirect\.java|redirect-chain|private prompt|FAKE_TOKEN/);
		assert.equal(JSON.parse(lines).reward, 0.9);
	} finally {
		await running.close();
	}
});

test("refreshes only versioned memories when adaptive research resumes from a checkpoint", async () => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-context-memory-resume-"));
	const repository = join(dir, "repository");
	await mkdir(repository);
	await writeFile(join(repository, "Cache.java"), "class Cache { int ttl = 30; }\n");
	await workspaceGit(repository, ["init", "--initial-branch=main", "--template="]);
	await workspaceGit(repository, ["add", "--", "Cache.java"]);
	await workspaceGit(repository, ["commit", "--no-gpg-sign", "-m", "建立测试仓库"]);
	const memory = new MemoryEngine(join(dir, "memory.sqlite"));
	const memoryEntry = memory.longTerm.add({
		kind: "semantic", projectId: "alpha", taskKind: "repo-research", title: "缓存策略",
		content: "旧上下文记忆：缓存 TTL 为 30 秒。", source: "Cache.java", sourceType: "user",
		sourceRef: "Cache.java", sourceQuote: "ttl = 30", sourceRevision: null,
	}, Date.now(), "测试初始记忆");
	const sessions = new SessionManager(join(dir, "sessions.sqlite"), async () => "unused");
	const inbox = new EventInbox(join(dir, "inbox.sqlite"));
	const secondStarted = Promise.withResolvers<void>();
	const releaseSecond = Promise.withResolvers<void>();
	let holdSecond = true;
	const secondContexts: string[] = [];
	const delegate: DelegateRuntime = async ({ role, message, context: modelContext }) => {
		if (role === "planner") return JSON.stringify({ tasks: [
			{ id: "verify-entry", objective: "核对缓存类声明", dependsOn: [] },
			{ id: "verify-ttl", objective: "核对缓存时长", dependsOn: ["verify-entry"] },
		] });
		if (role === "reviewer") return '{"kind":"accepted"}';
		const input = JSON.parse(message) as { currentTask: { taskId: string } };
		if (input.currentTask.taskId === "verify-ttl") {
			secondContexts.push(modelContext);
			if (holdSecond) {
				secondStarted.resolve();
				await releaseSecond.promise;
			}
		}
		return JSON.stringify({ kind: "verified", summary: input.currentTask.taskId,
			evidence: [{ path: "Cache.java", line: 1, quote: "class Cache" }] });
	};
	const running = await start(sessions, memory, new ToolRouter(await realpath(repository)), inbox, undefined, undefined, undefined,
		undefined, new Map(), delegate);
	let firstExecution: ReturnType<typeof running.execute> | undefined;
	try {
		const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
		const profile = await fetch(`${running.base}/v1/harness-profiles`, {
			method: "PUT", headers, body: JSON.stringify({ scope: { kind: "task", taskKind: "repo-research" }, version: null,
				config: { context: { memoryLimit: 6 }, planning: { mode: "adaptive", maxTasks: 2, maxReplans: 1 },
					toolRouting: { allowedTools: [REPO_READ], maxCalls: 4 }, workflow: { execution: "serial", maxParallel: 1 },
					interaction: { format: "sections" } },
			}),
		});
		assert.equal(profile.status, 200);
		const sessionId = sessions.create();
		const accepted = await post(running.base, "/v1/events", {
			sessionId, sourceId: "context-memory-resume", taskKind: "repo-research", projectId: "alpha",
			message: "分析缓存 TTL 并核对源码", sourcePaths: ["Cache.java"],
		});
		assert.equal(accepted.status, 202);
		const event = await accepted.json() as PersonalEvent;
		const firstClaim = inbox.claim(Date.now(), 30_000);
		assert.ok(firstClaim);
		firstExecution = running.execute(firstClaim.sessionId, firstClaim.turn, firstClaim.id, firstClaim.lease);
		await secondStarted.promise;
		const saved = inbox.checkpoints.get(event.id);
		assert.equal(saved?.kind, "planning");
		if (saved?.kind !== "planning") assert.fail();
		assert.equal(saved.checkpoint.progress.completed.length, 1);
		assert.equal(saved.checkpoint.memoryIndexVersion, memory.longTerm.indexVersion());
		assert.match(secondContexts[0] ?? "", /旧上下文记忆/);

		inbox.retry(firstClaim, "模拟 Worker 重启", Date.now());
		const updatedMemory = memory.longTerm.update(memoryEntry.id, memoryEntry.version, {
			...memoryEntry, content: "新上下文记忆：缓存 TTL 为 60 秒。",
		}, Date.now(), "测试记忆更新");
		assert.ok(updatedMemory);
		releaseSecond.resolve();
		await assert.rejects(firstExecution, /adaptive_lease_lost/);
		firstExecution = undefined;

		const resumedClaim = inbox.claim(Date.now() + 1, 30_000);
		assert.ok(resumedClaim);
		holdSecond = false;
		const resumed = await running.execute(resumedClaim.sessionId, resumedClaim.turn, resumedClaim.id, resumedClaim.lease);
		assert.equal(resumed.kind, "completed");
		assert.equal(secondContexts.length, 2);
		assert.match(secondContexts[1] ?? "", /新上下文记忆/);
		assert.doesNotMatch(secondContexts[1] ?? "", /旧上下文记忆/);
		if (resumed.kind === "completed") inbox.complete(resumedClaim, resumed.reply);
		assert.equal(inbox.get(event.id)?.status, "completed");
	} finally {
		releaseSecond.resolve();
		await firstExecution?.catch(() => {});
		await running.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("replans a repository DAG after a subagent cannot support its finding", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-dag-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	await writeFile(join(dir, "Cache.java"), "class Cache {\n int ttl = 60;\n}\n");
	const entry = { id: "entry", objective: "检查入口", dependsOn: [] };
	const expired = { id: "wrong-ttl", objective: "假设永不过期", dependsOn: [] };
	const oldSummary = { id: "old-summary", objective: "按原计划汇总", dependsOn: [entry.id, expired.id] };
	const alternative = { id: "real-ttl", objective: "核实实际配置", dependsOn: [entry.id] };
	const summary = { id: "summary", objective: "汇总入口与实际配置", dependsOn: [entry.id, alternative.id] };
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const calls: string[] = [];
	const plans: string[] = [];
	const delegate: DelegateRuntime = async ({ role, message, tools }) => {
		const input = JSON.parse(message) as {
			planning?: { cause: string };
			currentTask?: { taskId: string; objective: string };
			dependencies?: { taskId: string }[];
			completedSteps?: { taskId: string }[];
			evidenceReferences?: string[];
		};
		if (role === "planner") {
			assert.equal(tools, undefined);
			assert.ok(input.planning?.cause);
			plans.push(input.planning.cause);
			return JSON.stringify({ tasks: input.planning.cause === "initial" ? [entry, expired, oldSummary] : [alternative, summary] });
		}
		if (role === "reviewer") {
			assert.equal(tools, undefined);
			assert.equal(input.completedSteps?.length, 3);
			assert.ok(input.evidenceReferences?.some((reference) => reference === "Cache.java:2: ttl = 60"));
			assert.equal(input.evidenceReferences?.some((reference) => reference.includes("ttl = 999")), false);
			return '{"kind":"accepted"}';
		}
		assert.ok(input.currentTask);
		assert.ok(tools);
		const { taskId: id } = input.currentTask;
		calls.push(id);
		if (calls.length === 2) started.resolve();
		if (id === "entry" || id === "wrong-ttl") await release.promise;
		const result = await tools.invoke(REPO_READ, { path: "Cache.java", startLine: 1, endLine: 2 });
		assert.equal(result.isError, undefined);
		if (id === "summary") assert.deepEqual(input.dependencies?.map(({ taskId }) => taskId), [entry.id, alternative.id]);
		return JSON.stringify({
			kind: "verified", summary: `finding ${id}`,
			evidence: [{ path: "Cache.java", line: 2, quote: id === expired.id ? "ttl = 999" : "ttl = 60" }],
		});
	};
	const sessions = new SessionManager(":memory:", async (_id, message, prompt, tools) => {
		assert.equal(tools, undefined);
		assert.match(prompt ?? "", /使用带标题的节/);
		assert.match(message, /finding real-ttl/);
		assert.doesNotMatch(message, /finding wrong-ttl|finding old-summary/);
		return "已核实跳转缓存的过期时间。";
	});
	const router = new ToolRouter(await realpath(dir));
	const running = await start(sessions, undefined, router, undefined, undefined, undefined, undefined, undefined, new Map(), delegate);
	const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
	const submit = () => post(running.base, `/v1/sessions/${session}/messages`, { taskKind: "repo-research", message: "分析缓存", caseId: "cache-dag" });
	const session = sessions.create();
	try {
		const saved = await fetch(`${running.base}/v1/harness-profiles`, { method: "PUT", headers, body: JSON.stringify({
			scope: { kind: "task", taskKind: "repo-research" }, version: null,
			config: { planning: { mode: "adaptive", maxTasks: 4, maxReplans: 1 }, workflow: { execution: "parallel", maxParallel: 2 },
				toolRouting: { allowedTools: [REPO_READ], maxCalls: 4 }, interaction: { format: "sections" } },
		}) });
		assert.equal(saved.status, 200);
		const runningTask = submit();
		await started.promise;
		assert.deepEqual(calls, ["entry", "wrong-ttl"]);
		assert.equal((await submit()).status, 409);
		release.resolve();
		const response = await runningTask;
		assert.equal(response.status, 200);
		const { traceId, reply } = await response.json() as { traceId: string; reply: string };
		assert.match(reply, /已核实/);
		assert.deepEqual(plans, ["initial", "blocked"]);
		assert.deepEqual(calls, ["entry", "wrong-ttl", "real-ttl", "summary"]);
		const run = running.trajectories.get(traceId)?.run;
		assert.ok(run);
		assert.deepEqual(replayRun(run).divergences, []);
		assert.ok(run.steps.some((step) => step.kind === "finding" && step.taskId === "wrong-ttl" && step.outcome === "blocked"));
		assert.ok(run.steps.some((step) => step.kind === "quality" && step.outcome === "accepted"));
		assert.ok(run.steps.filter((step) => step.kind === "tool").every(({ dependsOn }) =>
			run.steps.some((step) => step.kind === "delegate" && dependsOn[0] === step.id)));
		assert.doesNotMatch(JSON.stringify(run), /Cache\.java|ttl = 60/);
	} finally {
		release.resolve();
		await running.close();
	}
});

test("runs a delegated tool call through an isolated Pi subprocess", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-delegate-pi-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	await writeFile(join(dir, "Delegate.py"), "def review(): pass\n");
	const tools = new ToolRouter(await realpath(dir)).repositoryTools();
	const runtime = createPiDelegateRuntime(fileURLToPath(new URL("./faux-pi.mjs", import.meta.url)), dir);
	const reply = await runtime({
		role: "subagent", message: "@delegate-read", context: "只读核对源码。",
		tools, usage: () => {}, signal: AbortSignal.timeout(5_000),
	});
	assert.match(reply, /Delegate\.py\n1: def review\(\): pass/);
});

function post(base: string, path: string, value?: object): Promise<Response> {
	return fetch(`${base}${path}`, {
		method: "POST",
		headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
		body: value === undefined ? undefined : JSON.stringify(value),
	});
}
