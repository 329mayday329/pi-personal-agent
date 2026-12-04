// Covers daily scheduling, report persistence, source isolation, and event replay.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { DailyIntelligence, renderDailyIntelligenceReport } from "../src/daily-intelligence.ts";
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

test("delivers a complete two-source mock report through the scheduled event and Outbox", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-daily-delivery-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const inbox = new EventInbox(join(dir, "inbox.sqlite"));
	const scheduler = new Scheduler(join(dir, "timers.sqlite"), inbox);
	const store = new DailyIntelligenceStore(join(dir, "daily.sqlite"));
	const now = Date.parse("2026-12-04T01:00:00Z");
	const event = scheduler.triggerDailyIntelligence(now);
	const daily = new DailyIntelligence(store, async () => ({
		kind: "ready",
		items: [{
			name: "sample-agent",
			url: "https://github.com/example/sample-agent",
			updatedAt: "2026-12-03T00:00:00Z",
			recentChange: "新增任务记忆模块",
			reason: "近期加入跨任务记忆",
			reference: "可参考它的记忆检索边界",
		}],
	}), async () => ({
		kind: "ready",
		items: [{
			bvid: "BVDAILY",
			title: "Agent 开发记录",
			uploader: "UP 主",
			duration: "08:20",
			url: "https://www.bilibili.com/video/BVDAILY",
			publishedAt: new Date(now - 60_000).toISOString(),
			description: "介绍最近一次 Agent 项目迭代。",
		}],
	}));
	const worker = startWorker(inbox, async () => ({ kind: "busy", traceId: "unused" }), undefined, (date) => daily.run(date, now));
	try {
		for (let attempt = 0; attempt < 20; attempt++) {
			if (inbox.get(event.id)?.status === "completed") break;
			await sleep(50);
		}
		assert.equal(inbox.get(event.id)?.status, "completed");
		const notification = inbox.notifications.pending(10).find((entry) => entry.eventId === event.id);
		assert.ok(notification);
		assert.match(notification.message, /GitHub 项目/);
		assert.match(notification.message, /sample-agent/);
		assert.match(notification.message, /B 站视频/);
		assert.match(notification.message, /BVDAILY/);
		assert.equal(store.get("2026-12-04")?.github.kind, "ready");
		assert.equal(store.get("2026-12-04")?.bilibili.kind, "ready");
	} finally {
		await worker.close();
		scheduler.close();
		inbox.close();
		store.close();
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

test("scores videos with all five dimensions and keeps only the best three", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-video-score-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const store = new DailyIntelligenceStore(join(dir, "daily.sqlite"));
	const now = Date.parse("2026-12-04T01:00:00Z");
	const report = new DailyIntelligence(store, async () => ({ kind: "empty", reason: "没有新项目。" }), async () => ({
		kind: "ready",
		items: [1, 2, 3, 4].map((number) => ({
			bvid: `BV${number}`,
			title: `AI Agent MCP 智能体 大模型 记忆 工具编排 架构源码原理解析实现实战 ${number}`,
			uploader: "UP 主",
			duration: "12:30",
			url: `https://www.bilibili.com/video/BV${number}`,
			publishedAt: new Date(now - number * 60_000).toISOString(),
			description: "GitHub 源码、项目文档和可复现的 Agent workflow 实现教程。论文、基准 benchmark、测评对比和演示证据。部署优化开发项目应用生产环境，提供清晰步骤与完整说明。同时提供测试数据、代码仓库链接、运行日志和对照实验结果，方便独立核对每个实现结论，并按步骤在本地环境中复现全部功能。",
		})),
	}));
	try {
		await report.run("2026-12-04", now);
		const videos = store.get("2026-12-04")?.bilibili;
		assert.equal(videos?.kind, "ready");
		if (videos?.kind !== "ready") throw new Error("Expected scored Bilibili results");
		assert.equal(videos.items.length, 3);
		assert.equal(videos.items[0]?.bvid, "BV1");
		for (const video of videos.items) {
			assert.equal(video.score, 100);
			assert.deepEqual(Object.values(video.dimensions), [30, 25, 20, 15, 10]);
			assert.equal(video.rationale.length, 5);
			assert.equal(video.recommendation, "new");
		}
		assert.match(renderDailyIntelligenceReport(store.get("2026-12-04")!), /推荐观看/);
	} finally {
		store.close();
	}
});

test("delivers both sections and no watch reminder when every video is below threshold", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-low-score-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const store = new DailyIntelligenceStore(join(dir, "daily.sqlite"));
	const now = Date.parse("2026-12-04T01:00:00Z");
	const report = new DailyIntelligence(store, async () => ({ kind: "empty", reason: "没有新项目。" }), async () => ({
		kind: "ready",
		items: [{
			bvid: "BVLOW",
			title: "AI Agent 更新",
			uploader: "UP 主",
			duration: "01:00",
			url: "https://www.bilibili.com/video/BVLOW",
			publishedAt: new Date(now - 60_000).toISOString(),
			description: "简单介绍。",
		}],
	}));
	try {
		const notification = await report.run("2026-12-04", now);
		assert.match(notification, /GitHub 项目/);
		assert.match(notification, /B 站视频/);
		assert.doesNotMatch(notification, /推荐观看\n/);
		assert.match(notification, /未达提醒阈值/);
	} finally {
		store.close();
	}
});

test("does not repeat a BV reminder within 30 days and reuses a report after restart", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-video-reminder-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const database = join(dir, "daily.sqlite");
	const store = new DailyIntelligenceStore(database);
	const firstNow = Date.parse("2026-12-04T01:00:00Z");
	let sourceCalls = 0;
	const report = new DailyIntelligence(store, async () => ({ kind: "empty", reason: "没有新项目。" }), async () => {
		sourceCalls++;
		return {
			kind: "ready",
			items: [{
				bvid: "BVREPEAT",
				title: "AI Agent MCP 智能体 大模型 记忆 工具编排 架构源码原理解析实现实战",
				uploader: "UP 主",
				duration: "12:30",
				url: "https://www.bilibili.com/video/BVREPEAT",
				publishedAt: new Date(firstNow - 60_000).toISOString(),
				description: "GitHub 源码、项目文档和可复现的 Agent workflow 实现教程。论文、基准 benchmark、测评对比和演示证据。部署优化开发项目应用生产环境，提供清晰步骤与完整说明。同时提供测试数据、代码仓库链接、运行日志和对照实验结果，方便独立核对每个实现结论，并按步骤在本地环境中复现全部功能。",
			}],
		};
	});
	try {
		await report.run("2026-12-04", firstNow);
		await report.run("2026-12-04", firstNow + 1_000);
		assert.equal(sourceCalls, 1);
		const next = new DailyIntelligence(store, async () => ({ kind: "empty", reason: "没有新项目。" }), async () => ({
			kind: "ready",
			items: [{
				bvid: "BVREPEAT",
				title: "AI Agent MCP 智能体 大模型 记忆 工具编排 架构源码原理解析实现实战",
				uploader: "UP 主",
				duration: "12:30",
				url: "https://www.bilibili.com/video/BVREPEAT",
				publishedAt: new Date(firstNow - 60_000).toISOString(),
				description: "GitHub 源码、项目文档和可复现的 Agent workflow 实现教程。论文、基准 benchmark、测评对比和演示证据。部署优化开发项目应用生产环境，提供清晰步骤与完整说明。同时提供测试数据、代码仓库链接、运行日志和对照实验结果，方便独立核对每个实现结论，并按步骤在本地环境中复现全部功能。",
			}],
		}));
		await next.run("2026-12-05", firstNow + 24 * 60 * 60 * 1000);
		const nextVideos = store.get("2026-12-05")?.bilibili;
		assert.equal(nextVideos?.kind, "ready");
		if (nextVideos?.kind === "ready") assert.equal(nextVideos.items[0]?.recommendation, "already_sent");
	} finally {
		store.close();
	}

	const reopened = new DailyIntelligenceStore(database);
	try {
		const resumed = new DailyIntelligence(reopened, async () => { throw new Error("saved report should be reused"); }, async () => {
			throw new Error("saved report should be reused");
		});
		const persisted = reopened.get("2026-12-04");
		assert.ok(persisted);
		assert.equal(await resumed.run("2026-12-04", firstNow + 5_000), renderDailyIntelligenceReport(persisted));
		const olderThanWindow = new DailyIntelligence(reopened, async () => ({ kind: "empty", reason: "没有新项目。" }), async () => ({
			kind: "ready",
			items: [{
				bvid: "BVREPEAT",
				title: "AI Agent MCP 智能体 大模型 记忆 工具编排 架构源码原理解析实现实战",
				uploader: "UP 主",
				duration: "12:30",
				url: "https://www.bilibili.com/video/BVREPEAT",
				publishedAt: "2026-12-03T00:00:00.000Z",
				description: "GitHub 源码、项目文档和可复现的 Agent workflow 实现教程。论文、基准 benchmark、测评对比和演示证据。部署优化开发项目应用生产环境，提供清晰步骤与完整说明。",
			}],
		}));
		await olderThanWindow.run("2027-01-05", firstNow + 32 * 24 * 60 * 60 * 1000);
		const videos = reopened.get("2027-01-05")?.bilibili;
		assert.equal(videos?.kind, "ready");
		if (videos?.kind === "ready") assert.equal(videos.items[0]?.recommendation, "new");
	} finally {
		reopened.close();
	}
});
