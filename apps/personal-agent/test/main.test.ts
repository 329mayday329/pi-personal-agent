// Starts the real gateway entry point and follows a timer through its worker to the Pi subprocess boundary.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { EventInbox } from "../src/event-inbox.ts";
import { Scheduler } from "../src/scheduler.ts";
import type { PersonalEvent } from "../src/event-inbox.ts";
import type { Notification } from "../src/notification-outbox.ts";
import type { Schedule } from "../src/scheduler.ts";

test("starts on loopback and delivers the result of a due timer through the event API", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-entry-"));
	const token = "gateway-entry-test-token-at-least-32-characters";
	const scheduledInbox = new EventInbox(join(dir, "inbox.sqlite"));
	const scheduledTimers = new Scheduler(join(dir, "timers.sqlite"), scheduledInbox);
	scheduledTimers.ensureDailyIntelligence(Date.now() + 24 * 60 * 60 * 1000);
	scheduledTimers.close();
	scheduledInbox.close();
	const child = spawn(process.execPath, [
		"--disable-warning=ExperimentalWarning",
		fileURLToPath(new URL("../src/main.ts", import.meta.url)),
		"--pi-entry", fileURLToPath(new URL("./faux-pi.mjs", import.meta.url)),
		"--port", "0",
		"--data-dir", dir,
	], {
		env: { ...process.env, PERSONAL_AGENT_TOKEN: token },
		stdio: ["ignore", "pipe", "inherit"],
	});
	const closed = once(child, "close");
	context.after(async () => {
		child.kill();
		await closed;
		await rm(dir, { recursive: true, force: true });
	});
	const lines = createInterface({ input: child.stdout });
	const [line] = await once(lines, "line", { signal: AbortSignal.timeout(5000) }) as [string];
	const match = /address: '127\.0\.0\.1'.*port: (\d+)/.exec(line);
	assert.ok(match, line);
	const base = `http://127.0.0.1:${match[1]}`;
	const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
	const created = await fetch(`${base}/v1/sessions`, { method: "POST", headers });
	assert.equal(created.status, 201);
	const { sessionId } = await created.json() as { sessionId: string };
	const scheduled = await fetch(`${base}/v1/timers`, {
		method: "POST",
		headers,
		body: JSON.stringify({ sessionId, dueAt: Date.now(), message: "scheduled check", notify: true }),
	});
	assert.equal(scheduled.status, 201);
	const { id } = await scheduled.json() as Schedule;
	for (let attempt = 0; attempt < 30; attempt++) {
		const timer = await fetch(`${base}/v1/timers/${id}`, { headers });
		const { lastEventId } = await timer.json() as Schedule;
		if (lastEventId !== null) {
			const event = await fetch(`${base}/v1/events/${lastEventId}`, { headers });
			const status = await event.json() as PersonalEvent;
			if (status.status === "completed") {
				assert.equal(status.reply, "scheduled check");
				const outbox = await fetch(`${base}/v1/notifications`, { headers });
				const { notifications } = await outbox.json() as { notifications: Notification[] };
				assert.equal(notifications.length, 1);
				assert.deepEqual(notifications.map(({ eventId, message }) => ({ eventId, message })), [
					{ eventId: lastEventId, message: "scheduled check" },
				]);
				const acknowledged = await fetch(`${base}/v1/notifications/${lastEventId}/acknowledge`, { method: "POST", headers });
				assert.equal(acknowledged.status, 200);
				const pending = await fetch(`${base}/v1/notifications`, { headers });
				assert.deepEqual(await pending.json(), { notifications: [] });
				return;
			}
			assert.notEqual(status.status, "failed", status.error ?? "timer failed");
		}
		await sleep(100);
	}
	assert.fail("Scheduled timer did not finish");
});
