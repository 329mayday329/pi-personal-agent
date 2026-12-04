// Covers daily scheduling, report persistence, source isolation, and event replay.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { DailyIntelligence } from "../src/daily-intelligence.ts";
import { shanghaiDate, todayNineInShanghai } from "../src/daily-intelligence-date.ts";
import { DailyIntelligenceStore } from "../src/daily-intelligence-store.ts";
import { EventInbox } from "../src/event-inbox.ts";
import { Scheduler } from "../src/scheduler.ts";
import { startWorker } from "../src/worker.ts";

test("queues one Beijing-date report from the 09:00 schedule or manual trigger", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-daily-schedule-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const now = Date.parse("2026-12-04T01:00:00.000Z");
	assert.equal(shanghaiDate(now), "2026-12-04");
	assert.equal(todayNineInShanghai(now), now);
	const inbox = new EventInbox(join(dir, "inbox.sqlite"));
	const scheduler = new Scheduler(join(dir, "timers.sqlite"), inbox);
	try {
		const daily = scheduler.ensureDailyIntelligence(now);
		assert.equal(scheduler.ensureDailyIntelligence(now).id, daily.id);
		assert.equal(scheduler.tick(now), 1);
		const scheduledId = scheduler.get(daily.id)?.lastEventId;
		assert.ok(scheduledId);
		const scheduled = inbox.get(scheduledId);
		assert.equal(scheduled?.status, "queued");
		const manual = scheduler.triggerDailyIntelligence(now + 60_000);
		assert.equal(manual.id, scheduled?.id);
		assert.equal(scheduler.tick(now + 60_000), 0);
		assert.equal(inbox.notifications.pending(10).length, 0);
	} finally {
		scheduler.close();
		inbox.close();
	}
});

test("recovers a claimed event after restart and places one completed report in Outbox", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-daily-recovery-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const inboxPath = join(dir, "inbox.sqlite");
	const firstInbox = new EventInbox(inboxPath);
	const turn = { message: "2026-12-04", taskKind: "daily-intelligence" as const, sourcePaths: [], notify: true };
	const event = firstInbox.enqueue("daily-intelligence:2026-12-04", "daily-intelligence", turn, Date.now());
	const interrupted = firstInbox.claim(Date.now(), 0);
	assert.ok(interrupted);
	firstInbox.close();

	const inbox = new EventInbox(inboxPath);
	let executions = 0;
	const worker = startWorker(inbox, async () => ({ kind: "busy", traceId: "unused" }), undefined, async (date) => {
		executions++;
		assert.equal(date, "2026-12-04");
		return "恢复后的完整日报";
	});
	try {
		for (let attempt = 0; attempt < 20; attempt++) {
			if (inbox.get(event.id)?.status === "completed") break;
			await sleep(50);
		}
		assert.equal(inbox.get(event.id)?.status, "completed");
		assert.equal(inbox.get(event.id)?.attempts, 2);
		assert.equal(executions, 1);
		assert.deepEqual(inbox.notifications.pending(10).map(({ eventId, message }) => ({ eventId, message })), [
			{ eventId: event.id, message: "恢复后的完整日报" },
		]);
		assert.equal(inbox.enqueue("daily-intelligence:2026-12-04", "daily-intelligence", turn, Date.now()).id, event.id);
		assert.equal(inbox.notifications.pending(10).length, 1);
	} finally {
		await worker.close();
		inbox.close();
	}
});

test("keeps both source sections when one source fails and persists the report", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-daily-report-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const database = join(dir, "daily.sqlite");
	const store = new DailyIntelligenceStore(database);
	const report = new DailyIntelligence(
		store,
		async () => ({ kind: "ready", items: [{
			name: "agent-project", url: "https://github.com/example/agent-project", updatedAt: "2026-12-03",
			recentChange: "加入任务记忆", reason: "实现了跨任务记忆", reference: "可参考记忆隔离方式",
		}] }),
		async () => { throw new Error("simulated Bilibili network error"); },
	);
	try {
		const notification = await report.run("2026-12-04", 1_796_428_800_000);
		assert.match(notification, /GitHub 项目/);
		assert.match(notification, /B 站视频/);
		assert.match(notification, /B 站搜索失败/);
		assert.equal(store.get("2026-12-04")?.github.kind, "ready");
		assert.deepEqual(store.get("2026-12-04")?.bilibili, { kind: "failed", reason: "B 站搜索失败。" });
	} finally {
		store.close();
	}
	const reopened = new DailyIntelligenceStore(database);
	try {
		assert.equal(reopened.recent(10)[0]?.date, "2026-12-04");
	} finally {
		reopened.close();
	}
});
