// Authenticated loopback HTTP routes for creating sessions and sending a text turn.

import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { type CodingTests, selectionOf } from "./coding-tests.ts";
import type { CodingWorkspaces } from "./coding-workspace.ts";
import type { TaskKind } from "./context-engine.ts";
import { RESEARCH_KEYS } from "./evaluator.ts";
import type { EventInbox } from "./event-inbox.ts";
import type { EvolutionEngine } from "./evolution-engine.ts";
import type { JavaContextEvolution } from "./java-context-evolution.ts";
import { contextExperimentOf, projectIdOf, type ResearchTaskKind } from "./java-context-experiment.ts";
import { replayRun, type RunReview } from "./run-trace.ts";
import { clearWebSessionCookie, hasWebSession, isLocalWebRequest, webSessionCookie } from "./web-auth.ts";
import { memoryDraftOf, type LongTermMemory } from "./long-term-memory.ts";
import type { JavaResearchPreferences, MemoryEngine } from "./memory-engine.ts";
import { profileConfigOf, profileScopeOf } from "./profile-input.ts";
import type { Scheduler } from "./scheduler.ts";
import type { PolicyEvolution } from "./policy-evolution.ts";
import { sandboxExecutionSummary } from "./sandbox-result.ts";
import type { SessionManager } from "./session-manager.ts";
import type { BilibiliBrowserClient } from "./daily-intelligence.ts";
import { renderDailyIntelligenceReport } from "./daily-intelligence.ts";
import type { DailyIntelligenceStore } from "./daily-intelligence-store.ts";
import { MAX_JAVA_SOURCES } from "./tool-router.ts";
import { assessTrajectoryDataset, trajectoryJsonl } from "./trajectory-dataset.ts";
import type { DatasetQuery, ResearchFeedback, TrajectoryStore } from "./trajectory-store.ts";
import type { ExecuteTurn, TurnInput } from "./workflow-manager.ts";

const MAX_REQUEST_BYTES = 64 * 1024;
const CHAT_PAGE = readFileSync(new URL("./web/index.html", import.meta.url));
const CHAT_SCRIPT = readFileSync(new URL("./web/chat.js", import.meta.url));
const WORKSPACE_STYLE = readFileSync(new URL("./web/workspace.css", import.meta.url));
const PI_ICON = readFileSync(new URL("./web/pi.ico", import.meta.url));

type GatewayServices = {
	sessions: SessionManager;
	memory: MemoryEngine;
	inbox: EventInbox;
	scheduler: Scheduler;
	trajectories: TrajectoryStore;
	evolution: EvolutionEngine;
	execute: ExecuteTurn;
	bilibiliBrowser?: BilibiliBrowserClient;
	dailyIntelligenceStore: DailyIntelligenceStore;
	contextEvolution?: JavaContextEvolution;
	policyEvolution?: PolicyEvolution;
	codingWorkspaces?: CodingWorkspaces;
	codingTests?: CodingTests;
};

export function createGateway(services: GatewayServices, token: string): Server {
	const { sessions, memory, inbox, scheduler, trajectories, evolution, execute, bilibiliBrowser, dailyIntelligenceStore,
		contextEvolution, policyEvolution, codingWorkspaces, codingTests } = services;
	const expected = createHash("sha256").update(`Bearer ${token}`).digest();
	return createServer(async (request, response) => {
		if (request.method === "GET" && request.url === "/") {
			response.writeHead(200, {
				"content-type": "text/html; charset=utf-8",
				"content-security-policy":
					"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
			});
			return response.end(CHAT_PAGE);
		}
		if (request.method === "GET" && request.url === "/chat.js") {
			response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
			return response.end(CHAT_SCRIPT);
		}
		if (request.method === "GET" && request.url === "/workspace.css") {
			response.writeHead(200, { "content-type": "text/css; charset=utf-8" });
			return response.end(WORKSPACE_STYLE);
		}
		if (request.method === "GET" && request.url === "/pi.ico") {
			response.writeHead(200, { "content-type": "image/x-icon" });
			return response.end(PI_ICON);
		}
		const supplied = createHash("sha256").update(request.headers.authorization ?? "").digest();
		const bearer = timingSafeEqual(supplied, expected);
		const now = Date.now();
		const web = hasWebSession(request, token, now);
		if (request.url === "/v1/web-connect" && request.method === "POST") {
			if (!bearer || !isLocalWebRequest(request)) return json(response, 401, { error: "unauthorized" });
			response.setHeader("Set-Cookie", webSessionCookie(token, now));
			return json(response, 200, { connected: true });
		}
		if (!bearer && !web) return json(response, 401, { error: "unauthorized" });
		try {
			if (request.method === "DELETE" && request.url === "/v1/web-connect") {
				response.setHeader("Set-Cookie", clearWebSessionCookie());
				return json(response, 200, { connected: false });
			}
			if (request.method === "GET" && request.url === "/v1/status") {
				const schedule = scheduler.dailyIntelligenceSchedule();
				const lastDaily = schedule?.lastEventId ? inbox.get(schedule.lastEventId) : undefined;
				return json(response, 200, {
					working: sessions.isWorking() || inbox.isWorking(now),
					pendingApprovals: inbox.approvals.pendingCount(now),
					nextDailyAt: schedule?.status === "scheduled" ? schedule.dueAt : null,
					lastDailyEventId: schedule?.lastEventId ?? null,
					lastDailyStatus: lastDaily?.status ?? null,
				});
			}
			if (request.method === "GET" && request.url === "/v1/web-conversations") {
				return json(response, 200, { conversations: sessions.webConversations() });
			}
			const [, webSessionId] = /^\/v1\/web-conversations\/([^/]+)$/.exec(request.url ?? "") ?? [];
			if (request.method === "GET" && webSessionId !== undefined) {
				if (!sessions.has(webSessionId)) return json(response, 404, { error: "session_not_found" });
				return json(response, 200, { turns: sessions.webTurns(webSessionId) });
			}
			const coding = /^\/v1\/coding-workspaces\/([^/]+)(?:\/(tests|commit)(?:\/([^/]+)(\/approve)?)?)?$/.exec(request.url ?? "");
			if (coding !== null && codingWorkspaces !== undefined) {
				return await codingRoute(request, response, codingWorkspaces, codingTests, inbox, coding);
			}
			if (request.method === "POST" && request.url === "/v1/sessions") {
				return json(response, 201, { sessionId: sessions.create() });
			}
			if (request.method === "POST" && request.url === "/v1/daily-intelligence/run") {
				return json(response, 202, scheduler.triggerDailyIntelligence(Date.now()));
			}
			if (request.method === "GET" && request.url?.startsWith("/v1/daily-intelligence/reports")) {
				const url = new URL(request.url, "http://127.0.0.1");
				const date = /^\/v1\/daily-intelligence\/reports\/([0-9]{4}-[0-9]{2}-[0-9]{2})$/.exec(url.pathname)?.[1];
				if (date !== undefined) {
					const report = dailyIntelligenceStore.get(date);
				return report === undefined
					? json(response, 404, { error: "daily_report_not_found" })
					: json(response, 200, { report, text: renderDailyIntelligenceReport(report) });
				}
				if (url.pathname !== "/v1/daily-intelligence/reports") return json(response, 404, { error: "not_found" });
				const rawLimit = url.searchParams.get("limit");
				const limit = rawLimit === null ? 30 : Number(rawLimit);
				if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return json(response, 400, { error: "invalid_report_limit" });
				const reports = dailyIntelligenceStore.recent(limit).map((report) => ({
					date: report.date,
					generatedAt: report.generatedAt,
					text: renderDailyIntelligenceReport(report),
				}));
				return json(response, 200, { reports });
			}
			if (request.url === "/v1/daily-intelligence/settings") {
				if (request.method === "GET") return json(response, 200, { threshold: dailyIntelligenceStore.threshold() });
				if (request.method !== "PUT") return json(response, 405, { error: "method_not_allowed" });
				const input = await readJson(request);
				if (input.kind === "too_large") return json(response, 413, { error: "settings_too_large" });
				const threshold = input.kind === "json" ? videoThresholdOf(input.value) : undefined;
				if (threshold === undefined) return json(response, 400, { error: "invalid_video_threshold" });
				dailyIntelligenceStore.setThreshold(threshold);
				return json(response, 200, { threshold });
			}
			if (request.method === "POST" && request.url === "/v1/daily-intelligence/bilibili/login") {
				if (bilibiliBrowser === undefined) return json(response, 503, { error: "bilibili_browser_unavailable" });
				try {
					await bilibiliBrowser.openLogin();
					return json(response, 202, { loginWindowOpened: true });
				} catch {
					return json(response, 503, { error: "bilibili_browser_unavailable" });
				}
			}
			if (request.method === "GET" && request.url === "/v1/daily-intelligence/bilibili/session") {
				if (bilibiliBrowser === undefined) return json(response, 503, { error: "bilibili_browser_unavailable" });
				try {
					return json(response, 200, { loggedIn: await bilibiliBrowser.isLoggedIn() });
				} catch {
					return json(response, 503, { error: "bilibili_browser_unavailable" });
				}
			}
			if (request.url === "/v1/preferences/java-research") {
				return await javaPreferences(request, response, memory);
			}
			if (request.method === "GET" && /^\/v1\/memory-summary(?:\?|$)/.test(request.url ?? "")) {
				const query = new URL(request.url ?? "", "http://127.0.0.1").searchParams;
				const projectId = query.get("projectId");
				if (projectId !== null && !projectIdOf(projectId)) return json(response, 400, { error: "invalid_memory_summary_scope" });
				const rawTaskKind = query.get("taskKind");
				const taskKind = rawTaskKind === null ? null : memoryTaskKindOf(rawTaskKind);
				if (rawTaskKind !== null && taskKind === undefined) {
					return json(response, 400, { error: "invalid_memory_summary_scope" });
				}
				return json(response, 200, {
					summary: memory.longTerm.summary({ projectId, taskKind: taskKind ?? null }, Date.now()),
				});
			}
			if (request.method === "GET" && /^\/v1\/memory-usage(?:\?|$)/.test(request.url ?? "")) {
				const query = new URL(request.url ?? "", "http://127.0.0.1").searchParams;
				const rawLimit = query.get("limit");
				const limit = rawLimit === null ? 100 : Number(rawLimit);
				if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) {
					return json(response, 400, { error: "invalid_memory_usage_limit" });
				}
				return json(response, 200, { usage: trajectories.memoryUsage(limit) });
			}
			if (request.url === "/v1/harness-profiles" || request.url?.startsWith("/v1/harness-profiles?")) {
				return await harnessProfiles(request, response, evolution);
			}
			const [, memoryRevisionId] = /^\/v1\/memories\/([^/]+)\/revisions$/.exec(request.url ?? "") ?? [];
			if (request.method === "GET" && memoryRevisionId !== undefined) {
				const revisions = memory.longTerm.revisions(memoryRevisionId);
				return revisions === undefined ? json(response, 404, { error: "memory_not_found" }) :
					json(response, 200, { revisions });
			}
			const memoryRoute = /^\/v1\/memories(?:\/([^/]+))?$/.exec(request.url ?? "");
			if (memoryRoute !== null) return await memories(request, response, memory.longTerm, memoryRoute[1]);
			if (request.method === "GET" && request.url === "/v1/memory-candidates") {
				return json(response, 200, { candidates: memory.candidates.pending() });
			}
			const [, memoryCandidateId] = /^\/v1\/memory-candidates\/([^/]+)$/.exec(request.url ?? "") ?? [];
			if (request.method === "PUT" && memoryCandidateId !== undefined) {
				const input = await readJson(request);
				if (input.kind === "too_large") return json(response, 413, { error: "approval_too_large" });
				const value = input.kind === "json" ? input.value : undefined;
				if (value === null || typeof value !== "object" || !("decision" in value) ||
					(value.decision !== "approve" && value.decision !== "reject")) {
					return json(response, 400, { error: "invalid_approval_decision" });
				}
				const candidate = memory.candidates.decide(memoryCandidateId, value.decision, Date.now());
				return candidate === undefined
					? json(response, 404, { error: "memory_candidate_not_found" })
					: json(response, 200, candidate);
			}
			if (request.method === "POST" && request.url === "/v1/events") {
				return await enqueueEvent(request, response, sessions, inbox);
			}
			const [, codingRunId] = /^\/v1\/coding-runs\/([a-f0-9-]{36})$/.exec(request.url ?? "") ?? [];
			if (request.method === "GET" && codingRunId !== undefined) {
				const run = inbox.codingRuns.get(codingRunId);
			return run === undefined ? json(response, 404, { error: "coding_run_not_found" }) :
				json(response, 200, { ...run, steps: inbox.codingTasks.steps(run.runId) });
			}
			const [, eventId] = /^\/v1\/events\/([^/]+)$/.exec(request.url ?? "") ?? [];
			if (request.method === "GET" && eventId !== undefined) {
				const event = inbox.get(eventId);
				return event === undefined ? json(response, 404, { error: "event_not_found" }) : json(response, 200, event);
			}
			if (request.method === "GET" && request.url === "/v1/notifications") {
				return json(response, 200, { notifications: inbox.notifications.pending(100) });
			}
			if (request.method === "GET" && request.url === "/v1/approvals") {
				return json(response, 200, { approvals: inbox.approvals.recent() });
			}
			const [, approvalId] = /^\/v1\/approvals\/([^/]+)$/.exec(request.url ?? "") ?? [];
			if (request.method === "PUT" && approvalId !== undefined) {
				const input = await readJson(request);
				if (input.kind === "too_large") return json(response, 413, { error: "approval_too_large" });
				const value = input.kind === "json" ? input.value : undefined;
				if (value === null || typeof value !== "object" || !("decision" in value) ||
					(value.decision !== "approve" && value.decision !== "reject")) {
					return json(response, 400, { error: "invalid_approval_decision" });
				}
				const approval = inbox.approvals.decide(approvalId, value.decision, Date.now());
				return approval === undefined ? json(response, 404, { error: "approval_not_found" }) : json(response, 200, approval);
			}
			const [, noticeId] = /^\/v1\/notifications\/([^/]+)\/acknowledge$/.exec(request.url ?? "") ?? [];
			if (request.method === "POST" && noticeId !== undefined) {
				return inbox.notifications.acknowledge(noticeId, Date.now())
					? json(response, 200, { acknowledged: true })
					: json(response, 404, { error: "notification_not_found" });
			}
			if (request.method === "POST" && request.url === "/v1/timers") {
				return await scheduleTimer(request, response, sessions, scheduler);
			}
			const [, timerId] = /^\/v1\/timers\/([^/]+)$/.exec(request.url ?? "") ?? [];
			if (timerId !== undefined && (request.method === "GET" || request.method === "DELETE")) {
				const timer = request.method === "GET" ? scheduler.get(timerId) : scheduler.cancel(timerId);
				return timer === undefined ? json(response, 404, { error: "timer_not_found" }) : json(response, 200, timer);
			}
			if (request.method === "GET" && request.url === "/v1/trajectories") {
				return json(response, 200, { trajectories: trajectories.recent(100) });
			}
			if (request.method === "GET" && request.url === "/v1/trajectory-dataset/java-research") {
				return json(response, 200, { schemaVersion: 1, runs: trajectories.dataset(100) });
			}
			const dataset = /^\/v1\/trajectory-dataset(?:\/(quality|jsonl))?(?:\?|$)/.exec(request.url ?? "");
			if (request.method === "GET" && dataset !== null) {
				const query = datasetQueryOf(new URL(request.url!, "http://127.0.0.1").searchParams);
				if (query === undefined) return json(response, 400, { error: "invalid_dataset_filter" });
				const runs = trajectories.exportRuns(query);
				if (dataset[1] === "quality") return json(response, 200, assessTrajectoryDataset(runs));
				if (dataset[1] === "jsonl") {
					response.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8",
						"content-disposition": 'attachment; filename="trajectory-dataset.jsonl"', "cache-control": "no-store" });
					return response.end(trajectoryJsonl(runs));
				}
				return json(response, 200, { schemaVersion: 2, runs });
			}
			const [, runId, runAction] = /^\/v1\/trajectories\/([^/]+)\/(review|replay)$/.exec(request.url ?? "") ?? [];
			if (runId !== undefined) {
				if (request.method === "GET" && runAction === "replay") {
					const run = trajectories.get(runId)?.run;
					return run === undefined ? json(response, 404, { error: "run_not_found" }) :
						json(response, 200, { runId, ...replayRun(run), steps: run.steps });
				}
				if (request.method === "PUT" && runAction === "review") {
					const input = await readJson(request);
					if (input.kind === "too_large") return json(response, 413, { error: "review_too_large" });
					const review = input.kind === "json" ? runReviewOf(input.value) : undefined;
					if (review === undefined) return json(response, 400, { error: "invalid_run_review" });
					return trajectories.review(runId, review) ? json(response, 200, { runId, review }) :
						json(response, 404, { error: "run_not_found" });
				}
			}
			if (request.url === "/v1/evolution/java-research") {
				if (request.method === "GET") return json(response, 200, { active: evolution.active(), candidates: evolution.history() });
				if (request.method === "POST") return json(response, 200, evolution.evolve(Date.now()));
			}
			const [, candidateVersion] = /^\/v1\/evolution\/java-research\/candidates\/([^/]+)\/approve$/.exec(request.url ?? "") ?? [];
			if (request.method === "PUT" && candidateVersion !== undefined) {
				const version = Number(candidateVersion);
				if (!Number.isSafeInteger(version) || version < 1) return json(response, 400, { error: "invalid_profile_version" });
				if (!evolution.approve(version, Date.now())) return json(response, 409, { error: "candidate_not_approvable" });
				return json(response, 200, { active: evolution.active() });
			}
			if (request.method === "PUT" && request.url === "/v1/evolution/java-research/active") {
				return await changeProfile(request, response, evolution);
			}
			if (request.method === "POST" && (request.url === "/v1/evolution/java-context" ||
				request.url === "/v1/evolution/repo-policy" || request.url === "/v1/evolution/task-policy")) {
				const javaContext = request.url === "/v1/evolution/java-context";
				const input = await readJson(request);
				if (input.kind === "too_large") return json(response, 413, { error: "experiment_too_large" });
				const value = input.kind === "json" ? input.value : undefined;
				const taskKind = javaContext ? "java-research" : request.url === "/v1/evolution/repo-policy"
					? "repo-research" : researchTaskKindOf(value);
				if (taskKind === undefined) return json(response, 400, { error: "invalid_experiment_task_kind" });
				const experimenter = javaContext ? contextEvolution : policyEvolution;
				if (experimenter === undefined) return json(response, 503, { error: "repository_not_configured" });
				const experiment = input.kind === "json" ? contextExperimentOf(value, taskKind) : undefined;
				if (experiment === undefined) return json(response, 400, { error: "invalid_context_experiment" });
				try {
					const result = await experimenter.propose(experiment);
					return json(response, result.kind === "busy" || result.kind === "base_changed" ? 409 : 200, result);
				} catch {
					return json(response, 502, { error: "context_experiment_failed" });
				}
			}
			if (request.method === "GET" && (request.url?.startsWith("/v1/evolution/java-context?") ||
				request.url?.startsWith("/v1/evolution/repo-policy?") || request.url?.startsWith("/v1/evolution/task-policy?"))) {
				const projectId = new URL(request.url, "http://127.0.0.1").searchParams.get("projectId");
				if (!projectIdOf(projectId)) return json(response, 400, { error: "invalid_project_id" });
				const taskKind = request.url.startsWith("/v1/evolution/java-context?") ? "java-research" :
					request.url.startsWith("/v1/evolution/repo-policy?") ? "repo-research" :
					researchTaskKindOf({ taskKind: new URL(request.url, "http://127.0.0.1").searchParams.get("taskKind") });
				if (taskKind === undefined) return json(response, 400, { error: "invalid_experiment_task_kind" });
				const scope = request.url.startsWith("/v1/evolution/java-context?")
					? { kind: "project", projectId } as const : { kind: "project-task", projectId, taskKind } as const;
				return json(response, 200, { active: evolution.active(scope), candidates: evolution.history(scope) });
			}
			if (request.method === "PUT" && (request.url === "/v1/evolution/java-context/active" ||
				request.url === "/v1/evolution/repo-policy/active" || request.url === "/v1/evolution/task-policy/active")) {
				return await changeEvaluatedProfile(request, response, evolution,
					request.url === "/v1/evolution/java-context/active" ? "java-context" :
						request.url === "/v1/evolution/repo-policy/active" ? "repo-policy" : "task-policy");
			}
			const [, traceId] = /^\/v1\/trajectories\/([^/]+)\/feedback$/.exec(request.url ?? "") ?? [];
			if (request.method === "PUT" && traceId !== undefined) {
				const input = await readJson(request);
				if (input.kind === "too_large") return json(response, 413, { error: "feedback_too_large" });
				const feedback = input.kind === "json" ? feedbackOf(input.value) : undefined;
				if (feedback === undefined) return json(response, 400, { error: "invalid_feedback" });
				const trace = trajectories.feedback(traceId, feedback);
				return trace === undefined ? json(response, 404, { error: "trace_not_found" }) : json(response, 200, trace);
			}
			const [, sessionId] = /^\/v1\/sessions\/([^/]+)\/messages$/.exec(request.url ?? "") ?? [];
			if (request.method !== "POST" || sessionId === undefined) return json(response, 404, { error: "not_found" });
			const input = await readJson(request);
			if (input.kind === "too_large") return json(response, 413, { error: "message_too_large" });
			const turn = input.kind === "json" ? messageOf(input.value) : undefined;
			if (turn === undefined) return json(response, 400, { error: "invalid_message" });
			const result = await execute(sessionId, turn);
			switch (result.kind) {
				case "completed":
					if (web) sessions.recordWebTurn(sessionId, turn.message, result.reply);
					return json(response, 200, { reply: result.reply, traceId: result.traceId, workspace: result.workspace });
				case "approval_required": {
					const approval = inbox.approvals.request(sessionId, result.traceId, result.action, Date.now());
					if (web) sessions.recordWebTurn(sessionId, turn.message, "日程已进入审批列表。");
					return json(response, 202, { approval, traceId: result.traceId });
				}
				case "missing":
					return json(response, 404, { error: "session_not_found" });
				case "busy":
					return json(response, 409, { error: "session_busy" });
				case "project_mismatch":
					return json(response, 409, { error: "project_mismatch" });
				default:
					return json(response, 400, { error: result.kind });
			}
		} catch {
			json(response, 502, { error: "turn_failed" });
		}
	});
}

async function codingRoute(
	request: IncomingMessage, response: ServerResponse, workspaces: CodingWorkspaces, tests: CodingTests | undefined,
	inbox: EventInbox, route: RegExpExecArray,
): Promise<void> {
	const [, workspaceId, action, testId, approval] = route;
	const workspace = await workspaces.get(workspaceId!);
	if (!workspace) return json(response, 404, { error: "coding_workspace_not_found" });
	if (action === undefined && request.method === "GET") {
		return json(response, 200, { workspace: workspace.reference, diff: await workspace.diff() });
	}
	if (!tests) return json(response, 503, { error: "coding_tests_not_configured" });
	if (action === "tests" && testId !== undefined && approval === undefined && request.method === "GET") {
		const receipt = tests.get(workspace, testId);
		return receipt ? json(response, 200, receipt) : json(response, 404, { error: "test_not_found" });
	}
	if (request.method !== "POST") return json(response, 405, { error: "method_not_allowed" });
	const input = await readJson(request);
	if (input.kind === "too_large") return json(response, 413, { error: "coding_request_too_large" });
	const value = input.kind === "json" ? input.value : undefined;
	if (action === "tests" && testId === undefined) {
		const selection = selectionOf(value);
		if (!selection) return json(response, 400, { error: "invalid_test_selection" });
		const receipt = await workspaces.use(workspace, () => tests.request(workspace, selection));
		return receipt ? json(response, 201, receipt) : json(response, 409, { error: "coding_workspace_busy" });
	}
	if (value === null || typeof value !== "object") return json(response, 400, { error: "invalid_coding_request" });
	if (action === "tests" && testId !== undefined && approval !== undefined) {
		const digest = "digest" in value ? value.digest : undefined;
		if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return json(response, 400, { error: "invalid_test_digest" });
		const runId = inbox.codingTasks.approval(testId)?.runId;
		const result = await workspaces.use(workspace, async () => await tests.approve(workspace, testId, digest, runId) ?? null);
		if (result === undefined) return json(response, 409, { error: "coding_workspace_busy" });
		if (result === null) return json(response, 404, { error: "test_not_found" });
		if (result.kind === "conflict") {
			if (result.reason === "workspace_changed") inbox.resumeCodingTest(workspaceId!, testId, "failed", Date.now());
			return json(response, 409, { error: result.reason });
		}
		if (result.receipt.status === "passed" || result.receipt.status === "failed" ||
			result.receipt.status === "no_tests" || result.receipt.status === "interrupted") {
			inbox.resumeCodingTest(workspaceId!, testId, result.receipt.status, Date.now(),
				result.receipt.execution === undefined ? undefined : sandboxExecutionSummary(result.receipt.execution));
		}
		return json(response, 200, result.receipt);
	}
	if (action === "commit" && testId === undefined) {
		const id = "testId" in value ? value.testId : undefined;
		const message = "message" in value ? value.message : undefined;
		if (typeof id !== "string" || typeof message !== "string" || message.trim() === "" || message.length > 150 || /[\r\n\0]/.test(message)) {
			return json(response, 400, { error: "invalid_commit_request" });
		}
		const result = await workspaces.use(workspace, () => tests.commit(workspace, id, message));
		if (!result) return json(response, 409, { error: "coding_workspace_busy" });
		return result.kind === "conflict" ? json(response, 409, { error: result.reason }) : json(response, 201, { revision: result.revision });
	}
	return json(response, 404, { error: "not_found" });
}

function videoThresholdOf(value: unknown): number | undefined {
	if (value === null || typeof value !== "object" || !("threshold" in value) ||
		typeof value.threshold !== "number" || !Number.isSafeInteger(value.threshold) || value.threshold < 0 || value.threshold > 100) {
		return undefined;
	}
	return value.threshold;
}

async function harnessProfiles(request: IncomingMessage, response: ServerResponse, evolution: EvolutionEngine): Promise<void> {
	if (request.method === "GET") {
		const query = Object.fromEntries(new URL(request.url ?? "", "http://127.0.0.1").searchParams);
		const scope = profileScopeOf(query);
		return scope === undefined ? json(response, 400, { error: "invalid_profile_scope" }) :
			json(response, 200, { active: evolution.active(scope), versions: evolution.history(scope) });
	}
	if (request.method !== "PUT" && request.method !== "POST") return json(response, 405, { error: "method_not_allowed" });
	const input = await readJson(request);
	if (input.kind === "too_large") return json(response, 413, { error: "profile_too_large" });
	const value = input.kind === "json" ? input.value : undefined;
	if (value === null || typeof value !== "object" || !("scope" in value) || !("version" in value) ||
		(value.version !== null && (typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1))) {
		return json(response, 400, { error: "invalid_profile" });
	}
	const scope = profileScopeOf(value.scope);
	if (scope === undefined) return json(response, 400, { error: "invalid_profile_scope" });
	if (request.method === "POST") {
		return evolution.selectProfile(scope, value.version, Date.now())
			? json(response, 200, { active: evolution.active(scope) })
			: json(response, 409, { error: "profile_not_approved" });
	}
	const config = "config" in value ? profileConfigOf(value.config) : undefined;
	if (config === undefined) return json(response, 400, { error: "invalid_profile_config" });
	const active = evolution.saveProfile(scope, config, value.version, Date.now());
	return active === undefined ? json(response, 409, { error: "profile_version_conflict" }) : json(response, 200, { active });
}

async function memories(request: IncomingMessage, response: ServerResponse, memory: LongTermMemory, id?: string): Promise<void> {
	if (id === undefined && request.method === "GET") return json(response, 200, { memories: memory.recent() });
	if (id !== undefined && request.method === "DELETE") {
		return memory.delete(id)
			? json(response, 200, { deleted: true })
			: json(response, 404, { error: "memory_not_found" });
	}
	if ((id === undefined && request.method !== "POST") || (id !== undefined && request.method !== "PUT")) {
		return json(response, 405, { error: "method_not_allowed" });
	}
	const input = await readJson(request);
	if (input.kind === "too_large") return json(response, 413, { error: "memory_too_large" });
	const value = input.kind === "json" ? input.value : undefined;
	const draft = memoryDraftOf(value);
	if (draft === undefined) return json(response, 400, { error: "invalid_memory" });
	if (id === undefined) return json(response, 201, memory.add(draft, Date.now(), "用户创建"));
	if (value === null || typeof value !== "object" || !("version" in value) ||
		typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1) {
		return json(response, 400, { error: "invalid_memory_version" });
	}
	const reason = "reason" in value ? value.reason : "用户编辑";
	if (typeof reason !== "string" || reason.trim() === "" || reason.length > 200) {
		return json(response, 400, { error: "invalid_memory_reason" });
	}
	const updated = memory.update(id, value.version, draft, Date.now(), reason.trim());
	return updated === undefined ? json(response, 409, { error: "memory_version_conflict" }) : json(response, 200, updated);
}

function memoryTaskKindOf(value: string): TaskKind | undefined {
	switch (value) {
		case "conversation":
		case "java-research":
		case "repo-research":
		case "repo-coding":
		case "calendar":
		case "daily-intelligence":
			return value;
		default:
			return undefined;
	}
}

async function changeProfile(request: IncomingMessage, response: ServerResponse, evolution: EvolutionEngine): Promise<void> {
	const input = await readJson(request);
	const value = input.kind === "json" ? input.value : undefined;
	if (
		value === null ||
		typeof value !== "object" ||
		!("version" in value) ||
		(value.version !== null &&
			(typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1))
	) {
		return json(response, 400, { error: "invalid_profile_version" });
	}
	if (!evolution.activate(value.version, Date.now())) return json(response, 409, { error: "profile_not_approved" });
	return json(response, 200, { active: evolution.active() });
}

async function changeEvaluatedProfile(
	request: IncomingMessage, response: ServerResponse, evolution: EvolutionEngine,
	kind: "java-context" | "repo-policy" | "task-policy",
): Promise<void> {
	const input = await readJson(request);
	if (input.kind === "too_large") return json(response, 413, { error: "approval_too_large" });
	const value = input.kind === "json" ? input.value : undefined;
	if (value === null || typeof value !== "object" || !("projectId" in value) || !projectIdOf(value.projectId) ||
		!("decision" in value) || (value.decision !== "approve" && value.decision !== "rollback") ||
		!("version" in value)) return json(response, 400, { error: "invalid_context_deployment" });
	const version = value.version;
	const now = Date.now();
	if (version !== null && (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1)) {
		return json(response, 400, { error: "invalid_profile_version" });
	}
	if (value.decision === "approve" && version === null) return json(response, 400, { error: "invalid_profile_version" });
	const taskKind = kind === "java-context" ? "java-research" : kind === "repo-policy" ? "repo-research" : researchTaskKindOf(value);
	if (taskKind === undefined) return json(response, 400, { error: "invalid_experiment_task_kind" });
	const scope = kind === "java-context" ? { kind: "project", projectId: value.projectId } as const :
		{ kind: "project-task", projectId: value.projectId, taskKind } as const;
	const deployed = scope.kind === "project" ? value.decision === "approve" && version !== null
		? evolution.approveJavaContext(value.projectId, version, now) : evolution.rollbackJavaContext(value.projectId, version, now)
		: value.decision === "approve" && version !== null
		? evolution.approvePolicy(value.projectId, taskKind, version, now) : evolution.selectProfile(scope, version, now);
	return deployed ? json(response, 200, { active: evolution.active(scope) }) :
		json(response, 409, { error: "candidate_not_approvable" });
}

function researchTaskKindOf(value: unknown): ResearchTaskKind | undefined {
	if (value === null || typeof value !== "object" || !("taskKind" in value)) return undefined;
	return value.taskKind === "java-research" || value.taskKind === "repo-research" ? value.taskKind : undefined;
}

function feedbackOf(value: unknown): ResearchFeedback | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	const entries = Object.entries(value);
	if (entries.length === 0 || !entries.every(([key, flag]) =>
		RESEARCH_KEYS.some((researchKey) => researchKey === key) && typeof flag === "boolean"
	)) return undefined;
	return Object.fromEntries(entries);
}

function runReviewOf(value: unknown): RunReview | undefined {
	if (value === null || typeof value !== "object" ||
		!("outcome" in value) || (value.outcome !== "accepted" && value.outcome !== "needs_correction") ||
		!("missingEvidence" in value) || typeof value.missingEvidence !== "boolean" ||
		!("corrections" in value) || typeof value.corrections !== "number" ||
		!Number.isSafeInteger(value.corrections) || value.corrections < 0) return undefined;
	const reward = "reward" in value ? value.reward : undefined;
	if (reward !== undefined && (typeof reward !== "number" || !Number.isFinite(reward) || reward < 0 || reward > 1)) return undefined;
	return { outcome: value.outcome, missingEvidence: value.missingEvidence, corrections: value.corrections, reward };
}

function datasetQueryOf(query: URLSearchParams): DatasetQuery | undefined {
	const taskKind = query.get("taskKind") ?? undefined;
	const projectId = query.get("projectId") ?? undefined;
	const caseId = query.get("caseId") ?? undefined;
	const outcome = query.get("outcome") ?? undefined;
	const limit = Number(query.get("limit") ?? 100);
	const offset = Number(query.get("offset") ?? 0);
	const reward = query.get("minReward");
	const version = query.get("profileVersion");
	const minReward = reward === null ? undefined : Number(reward);
	const profileVersion = version === null ? undefined : Number(version);
	const reviewedOnly = query.get("reviewedOnly") ?? "true";
	if (taskKind !== undefined && taskKind !== "conversation" && taskKind !== "calendar" && taskKind !== "daily-intelligence" &&
		taskKind !== "java-research" && taskKind !== "repo-research" && taskKind !== "repo-coding") return undefined;
	if (projectId !== undefined && !projectIdOf(projectId) || caseId !== undefined && !/^[\w.-]{1,100}$/.test(caseId) ||
		outcome !== undefined && !/^[a-z_]{1,60}$/.test(outcome) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
		!Number.isSafeInteger(offset) || offset < 0 || minReward !== undefined && (reward === "" || !Number.isFinite(minReward) || minReward < 0 || minReward > 1) ||
		profileVersion !== undefined && (!Number.isSafeInteger(profileVersion) || profileVersion < 1) ||
		(reviewedOnly !== "true" && reviewedOnly !== "false")) return undefined;
	return { taskKind, projectId, caseId, outcome, minReward, profileVersion, reviewedOnly: reviewedOnly === "true", limit, offset };
}

async function scheduleTimer(
	request: IncomingMessage,
	response: ServerResponse,
	sessions: SessionManager,
	scheduler: Scheduler,
): Promise<void> {
	const input = await readJson(request);
	if (input.kind === "too_large") return json(response, 413, { error: "timer_too_large" });
	const value = input.kind === "json" ? input.value : undefined;
	if (
		value === null ||
		typeof value !== "object" ||
		!("sessionId" in value) ||
		typeof value.sessionId !== "string" ||
		!("dueAt" in value) ||
		typeof value.dueAt !== "number" ||
		!Number.isSafeInteger(value.dueAt) ||
		value.dueAt < 0 ||
		value.dueAt > 8_640_000_000_000_000
	) {
		return json(response, 400, { error: "invalid_timer" });
	}
	const repeatMs = "repeatMs" in value ? value.repeatMs : null;
	if (
		repeatMs !== null &&
		(typeof repeatMs !== "number" || !Number.isSafeInteger(repeatMs) || repeatMs < 1000 || repeatMs > 31_536_000_000)
	) {
		return json(response, 400, { error: "invalid_recurrence" });
	}
	const turn = messageOf(value);
	if (turn === undefined) return json(response, 400, { error: "invalid_message" });
	if (!sessions.has(value.sessionId)) return json(response, 404, { error: "session_not_found" });
	return json(response, 201, scheduler.schedule(value.sessionId, turn, value.dueAt, repeatMs));
}

async function enqueueEvent(
	request: IncomingMessage,
	response: ServerResponse,
	sessions: SessionManager,
	inbox: EventInbox,
): Promise<void> {
	const input = await readJson(request);
	if (input.kind === "too_large") return json(response, 413, { error: "event_too_large" });
	const value = input.kind === "json" ? input.value : undefined;
	if (
		value === null ||
		typeof value !== "object" ||
		!("sourceId" in value) ||
		typeof value.sourceId !== "string" ||
		!/^[\w:.-]{1,128}$/.test(value.sourceId) ||
		!("sessionId" in value) ||
		typeof value.sessionId !== "string"
	) {
		return json(response, 400, { error: "invalid_event" });
	}
	const turn = messageOf(value);
	if (turn === undefined) return json(response, 400, { error: "invalid_message" });
	if (!sessions.has(value.sessionId)) return json(response, 404, { error: "session_not_found" });
	return json(response, 202, inbox.enqueue(`gateway:${value.sourceId}`, value.sessionId, turn, Date.now()));
}

async function javaPreferences(request: IncomingMessage, response: ServerResponse, memory: MemoryEngine): Promise<void> {
	switch (request.method) {
		case "GET":
			return json(response, 200, { preferences: memory.getJavaResearch() });
		case "DELETE":
			memory.clearJavaResearch();
			return json(response, 200, { preferences: null });
		case "PUT": {
			const input = await readJson(request);
			if (input.kind === "too_large") return json(response, 413, { error: "preferences_too_large" });
			if (input.kind !== "json" || !isJavaPreferences(input.value)) {
				return json(response, 400, { error: "invalid_preferences" });
			}
			memory.setJavaResearch(input.value);
			return json(response, 200, { preferences: input.value });
		}
		default:
			return json(response, 405, { error: "method_not_allowed" });
	}
}

function isJavaPreferences(value: unknown): value is JavaResearchPreferences {
	return (
		value !== null &&
		typeof value === "object" &&
		"architectureFirst" in value &&
		typeof value.architectureFirst === "boolean" &&
		"traceCalls" in value &&
		typeof value.traceCalls === "boolean" &&
		"conciseCode" in value &&
		typeof value.conciseCode === "boolean" &&
		"interviewSummary" in value &&
		typeof value.interviewSummary === "boolean"
	);
}

function messageOf(value: unknown): TurnInput | undefined {
	if (
		value === null ||
		typeof value !== "object" ||
		!("message" in value) ||
		typeof value.message !== "string" ||
		value.message.trim() === ""
	) return undefined;
	const taskKind = "taskKind" in value ? value.taskKind : "conversation";
	if (taskKind !== "conversation" && taskKind !== "java-research" && taskKind !== "repo-research" && taskKind !== "repo-coding" && taskKind !== "calendar") return undefined;
	const sourcePaths: unknown = "sourcePaths" in value ? value.sourcePaths : [];
	if (
		!Array.isArray(sourcePaths) ||
		sourcePaths.length > MAX_JAVA_SOURCES ||
		!sourcePaths.every((path: unknown): path is string => typeof path === "string" && path.length > 0) ||
		(taskKind !== "java-research" && taskKind !== "repo-research" && taskKind !== "repo-coding" && sourcePaths.length > 0)
	) {
		return undefined;
	}
	const projectId: unknown = "projectId" in value ? value.projectId : undefined;
	if (projectId !== undefined && (typeof projectId !== "string" || projectId.trim() === "" || projectId.length > 512 ||
		/[\u0000-\u001f]/.test(projectId))) {
		return undefined;
	}
	const notify = "notify" in value ? value.notify : false;
	if (typeof notify !== "boolean") return undefined;
	const caseId = "caseId" in value ? value.caseId : undefined;
	if (caseId !== undefined && (typeof caseId !== "string" || !/^[\w.-]{1,100}$/.test(caseId))) return undefined;
	const workspaceId = "workspaceId" in value ? value.workspaceId : undefined;
	if (workspaceId !== undefined && (taskKind !== "repo-coding" || typeof workspaceId !== "string" ||
		!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(workspaceId))) return undefined;
	return { message: value.message, taskKind, sourcePaths, ...(projectId === undefined ? {} : { projectId: projectId.trim() }), caseId, workspaceId, notify };
}

type Input = { kind: "json"; value: unknown } | { kind: "invalid" } | { kind: "too_large" };

async function readJson(request: IncomingMessage): Promise<Input> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request.iterator({ destroyOnReturn: false })) {
		size += chunk.length;
		if (size > MAX_REQUEST_BYTES) {
			request.resume();
			return { kind: "too_large" };
		}
		chunks.push(chunk);
	}
	try {
		return { kind: "json", value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		return { kind: "invalid" };
	}
}

function json(response: ServerResponse, status: number, value: object): void {
	response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
	response.end(JSON.stringify(value));
}
