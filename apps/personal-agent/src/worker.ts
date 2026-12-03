// Processes inbox rows in order and returns idle between ready events.

import { setTimeout as sleep } from "node:timers/promises";
import type { EventInbox } from "./event-inbox.ts";
import type { ExecuteTurn } from "./workflow-manager.ts";

const POLL_MS = 500;
const LEASE_MS = 180_000;
const RETRY_MS = 2_000;
const MAX_ATTEMPTS = 3;

export function startWorker(inbox: EventInbox, execute: ExecuteTurn): { close(): Promise<void>; done: Promise<void> } {
	const stop = new AbortController();
	const done = work(inbox, execute, stop.signal);
	return {
		done,
		close: () => {
			stop.abort();
			return done;
		},
	};
}

async function work(inbox: EventInbox, execute: ExecuteTurn, signal: AbortSignal): Promise<void> {
	while (!signal.aborted) {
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
		let result: Awaited<ReturnType<ExecuteTurn>>;
		try {
			result = await execute(claim.sessionId, claim.turn, claim.id);
		} catch {
			if (claim.attempts < MAX_ATTEMPTS) inbox.retry(claim, "turn_failed", Date.now() + RETRY_MS);
			else inbox.fail(claim, "turn_failed");
			continue;
		}
		if (result.kind === "completed") inbox.complete(claim, result.reply);
		else if (result.kind === "busy" && claim.attempts < MAX_ATTEMPTS) {
			inbox.retry(claim, "session_busy", Date.now() + RETRY_MS);
		} else inbox.fail(claim, result.kind);
	}
}
