// Claims survive a worker restart and a late owner cannot overwrite the new owner's result.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EventInbox } from "../src/event-inbox.ts";
import type { TurnInput } from "../src/workflow-manager.ts";

test("reclaims a durable event only after expiration and fences stale completion", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-inbox-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const database = join(dir, "inbox.sqlite");
	const turn: TurnInput = { message: "first", taskKind: "conversation", sourcePaths: [], notify: true };
	const first = new EventInbox(database);
	const event = first.enqueue("source-first", "session", turn, 100);
	const beforeRestart = first.claim(100, 10);
	assert.ok(beforeRestart);
	first.close();
	const second = new EventInbox(database);
	try {
		second.enqueue("source-second", "session", { ...turn, message: "second" }, 100);
		assert.equal(second.claim(109, 10), undefined);
		const recovered = second.claim(110, 10);
		assert.ok(recovered);
		assert.equal(recovered.id, event.id);
		assert.equal(recovered.attempts, 2);
		second.complete(beforeRestart, "stale");
		assert.equal(second.get(event.id)?.status, "running");
		assert.deepEqual(second.notifications.pending(10), []);
		second.complete(recovered, "recovered");
		assert.equal(second.get(event.id)?.reply, "recovered");
		assert.equal(second.notifications.pending(10)[0]?.message, "recovered");
		assert.equal(second.notifications.acknowledge(event.id, 111), true);
		assert.equal(second.notifications.acknowledge(event.id, 112), true);
		assert.deepEqual(second.notifications.pending(10), []);
		const quiet = second.claim(113, 10);
		assert.ok(quiet);
		assert.equal(quiet.turn.message, "second");
		second.complete(quiet, " ");
		assert.deepEqual(second.notifications.pending(10), []);
	} finally {
		second.close();
	}
});

test("renews only the current, unexpired event claim while a workflow is running", () => {
	const inbox = new EventInbox(":memory:");
	try {
		inbox.enqueue("repo-task", "session", { taskKind: "repo-research", message: "analyse", sourcePaths: [] }, 100);
		const current = inbox.claim(100, 10);
		assert.ok(current);
		assert.ok(inbox.renew(current, 105, 10));
		assert.equal(inbox.claim(110, 10), undefined);
		assert.equal(inbox.renew(current, 115, 10), false);
		const recovered = inbox.claim(115, 10);
		assert.ok(recovered);
		assert.equal(inbox.renew(current, 116, 10), false);
		assert.ok(inbox.renew(recovered, 116, 10));
	} finally {
		inbox.close();
	}
});
