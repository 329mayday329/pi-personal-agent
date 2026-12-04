// Processes inbox rows in order and returns idle between ready events.

import { setTimeout as sleep } from "node:timers/promises";
import type { CalendarConnector } from "./calendar-action.ts";
import type { EventInbox } from "./event-inbox.ts";
import { RunTrace } from "./run-trace.ts";
import { toolError } from "./runtime-tools.ts";
import type { TrajectoryStore } from "./trajectory-store.ts";
import type { ExecuteTurn } from "./workflow-manager.ts";

const POLL_MS = 500;
const LEASE_MS = 180_000;
const RETRY_MS = 2_000;
const MAX_ATTEMPTS = 3;

export function startWorker(
	inbox: EventInbox,
	execute: ExecuteTurn,
	calendar: CalendarConnector | undefined,
	executeDailyIntelligence: (date: string) => Promise<string>,
	trajectories?: TrajectoryStore,
): { close(): Promise<void>; done: Promise<void> } {
	const stop = new AbortController();
	const done = work(inbox, execute, stop.signal, calendar, executeDailyIntelligence, trajectories);
	return {
		done,
		close: () => {
			stop.abort();
			return done;
		},
	};
}

async function work(
	inbox: EventInbox,
	execute: ExecuteTurn,
	signal: AbortSignal,
	calendar: CalendarConnector | undefined,
	executeDailyIntelligence: (date: string) => Promise<string>,
	trajectories?: TrajectoryStore,
): Promise<void> {
	while (!signal.aborted) {
		const action = inbox.approvals.claim(Date.now());
		if (action !== undefined) {
			const startedAt = Date.now();
			const observed = new RunTrace([], []);
			const observe = observed.startTool("calendar-write", undefined);
			let outcome: "completed" | "uncertain" | "revoked" = "completed";
			if (calendar === undefined || action.approval.action.target.id !== calendar.target.id) {
				outcome = "revoked";
			} else {
				try {
					await calendar.execute(action.approval.action, action.approval.id);
				} catch {
					outcome = "uncertain";
				}
			}
			const endedAt = Date.now();
			inbox.approvals.finish(action, outcome, endedAt);
			if (trajectories !== undefined) {
				const elapsedMs = endedAt - startedAt;
				observe(outcome === "completed" ? { text: "completed" } :
					toolError(outcome === "revoked" ? "此任务未授权该工具。" : "工具执行失败。"), elapsedMs);
				const original = trajectories.get(action.approval.traceId);
				trajectories.record({
					taskKind: "calendar", sessionId: action.approval.sessionId, eventId: action.approval.eventId ?? undefined,
					relatedRunId: action.approval.traceId, caseId: original?.caseId, profileSnapshot: original?.profileSnapshot,
					preferences: null, sourceCount: 0, startedAt, elapsedMs, outcome, run: observed.finish(null, outcome, elapsedMs),
				});
			}
			continue;
		}
		const claim = inbox.claim(Date.now(), LEASE_MS);
		if (claim === undefined) {
			try {
				await sleep(POLL_MS, undefined, { signal });
			} catch (error) {
				if (!signal.aborted) throw error;
			}
			continue;
		}
		if (claim.attempts > MAX_ATTEMPTS) {
			inbox.fail(claim, "attempts_exhausted");
			continue;
		}
		if (claim.turn.taskKind === "daily-intelligence") {
			const startedAt = Date.now();
			const observed = new RunTrace([], []);
			const observe = observed.startTool("daily-intelligence", undefined);
			let outcome = "completed";
			try {
				const reply = await executeDailyIntelligence(claim.turn.message);
				inbox.complete(claim, reply);
				observe({ text: reply }, Date.now() - startedAt);
			} catch {
				outcome = "daily_intelligence_failed";
				observe(toolError("工具执行失败。"), Date.now() - startedAt);
				if (claim.attempts < MAX_ATTEMPTS) inbox.retry(claim, "daily_intelligence_failed", Date.now() + RETRY_MS);
				else inbox.fail(claim, "daily_intelligence_failed");
			}
			const elapsedMs = Date.now() - startedAt;
			trajectories?.record({
				sessionId: claim.sessionId, eventId: claim.id, taskKind: "daily-intelligence", preferences: null, sourceCount: 0,
				startedAt, elapsedMs, outcome, run: observed.finish(null, outcome, elapsedMs),
			});
			continue;
		}
		let result: Awaited<ReturnType<ExecuteTurn>>;
		const heartbeat = setInterval(() => inbox.renew(claim, Date.now(), LEASE_MS), LEASE_MS / 3).unref();
		try {
			result = await execute(claim.sessionId, claim.turn, claim.id, claim.lease);
		} catch {
			if (claim.attempts < MAX_ATTEMPTS) inbox.retry(claim, "turn_failed", Date.now() + RETRY_MS);
			else inbox.fail(claim, "turn_failed");
			continue;
		} finally {
			clearInterval(heartbeat);
		}
		if (result.kind === "completed") inbox.complete(claim, result.reply);
		else if (result.kind === "approval_required") {
			inbox.approvals.request(claim.sessionId, result.traceId, result.action, Date.now(), claim);
		} else if (result.kind === "coding_approval_required") {
			inbox.awaitCodingTest(claim, {
				runId: result.runId,
				workspaceId: result.workspaceId,
				revision: result.revision,
				stepId: result.stepId,
				testId: result.testId,
				digest: result.digest,
				selection: result.selection,
			}, Date.now());
		} else if (result.kind === "busy" && claim.attempts < MAX_ATTEMPTS) {
			inbox.retry(claim, "session_busy", Date.now() + RETRY_MS);
		} else inbox.fail(claim, result.kind);
	}
}
