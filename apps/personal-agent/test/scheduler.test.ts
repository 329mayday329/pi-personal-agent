// Checks crash replay, recurring cadence, and cancellation without wall-clock waits.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EventInbox } from "../src/event-inbox.ts";
import { Scheduler } from "../src/scheduler.ts";
import type { TurnInput } from "../src/workflow-manager.ts";

test("replays a committed occurrence and collapses missed periods without changing cadence", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-timers-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const database = join(dir, "timers.sqlite");
	const inbox = new EventInbox(":memory:");
	const turn: TurnInput = { message: "check the repository", taskKind: "conversation", sourcePaths: [] };
	const first = new Scheduler(database, inbox);
	const one = first.schedule("session", turn, 1000, null);
	const periodic = first.schedule("session", turn, 2000, 1000);
	const cancelled = first.schedule("session", turn, 3000, null);
	assert.equal(first.cancel(cancelled.id)?.status, "cancelled");
	const published = inbox.enqueue(`timer:${one.id}:1000`, "session", turn, 1000);
	first.close();
	const next = new Scheduler(database, inbox);
	try {
		assert.equal(next.tick(5500), 2);
		assert.equal(next.get(one.id)?.status, "fired");
		assert.equal(next.get(one.id)?.lastEventId, published.id);
		assert.equal(next.get(periodic.id)?.dueAt, 6000);
		assert.equal(next.get(cancelled.id)?.lastEventId, null);
		assert.equal(next.tick(5500), 0);
		const firstClaim = inbox.claim(5500, 10);
		assert.ok(firstClaim);
		assert.equal(firstClaim.id, published.id);
		inbox.complete(firstClaim, "done");
		const secondClaim = inbox.claim(5500, 10);
		assert.ok(secondClaim);
		assert.equal(secondClaim.id, next.get(periodic.id)?.lastEventId);
		inbox.complete(secondClaim, "done");
		assert.equal(inbox.claim(5500, 10), undefined);
	} finally {
		next.close();
		inbox.close();
	}
});
