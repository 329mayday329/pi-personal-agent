// Covers Bilibili result parsing, the 14-day cutoff, deduplication, and login status.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { BilibiliBrowserClient, BilibiliVideo } from "../src/daily-intelligence.ts";
import { bilibiliVideoFromCard, createBilibiliSource } from "../src/bilibili-intelligence.ts";

const reportDate = "2026-12-04";
const reportTime = Date.parse("2026-12-04T01:00:00.000Z");

test("parses a search result card and relative publication date", () => {
	const video = bilibiliVideoFromCard({
		href: "https://www.bilibili.com/video/BV1ab411c7mD/?spm_id_from=search",
		title: "  Agent 源码解析  ",
		uploader: "研究员",
		duration: "18:42",
		published: "3小时前",
		description: "逐段分析工具路由实现。",
	}, reportDate, reportTime);
	assert.deepEqual(video, {
		bvid: "BV1ab411c7mD",
		title: "Agent 源码解析",
		uploader: "研究员",
		duration: "18:42",
		url: "https://www.bilibili.com/video/BV1ab411c7mD",
		publishedAt: "2026-12-03T22:00:00.000Z",
		description: "逐段分析工具路由实现。",
	});
});

test("filters videos older than 14 days, deduplicates BV IDs, and returns newest first", async () => {
	const videos = [
		video("BVnewest", "2026-12-04T00:30:00.000Z"),
		video("BVrepeat", "2026-11-21T01:00:00.000Z"),
		video("BVrepeat", "2026-11-22T01:00:00.000Z"),
		video("BVold", "2026-11-20T00:59:59.000Z"),
	];
	const result = await createBilibiliSource(browser({ kind: "ready", items: videos }))(reportDate, reportTime);
	assert.equal(result.kind, "ready");
	if (result.kind !== "ready") return;
	assert.deepEqual(result.items.map(({ bvid }) => bvid), ["BVnewest", "BVrepeat"]);
	assert.equal(result.items[1].publishedAt, "2026-11-22T01:00:00.000Z");
});

test("preserves login-required and empty source states", async () => {
	assert.deepEqual(await createBilibiliSource(browser({ kind: "login_required" }))(reportDate, reportTime), {
		kind: "login_required",
		reason: "B 站需要登录，请在 Web 页面打开登录窗口并手动登录。",
	});
	assert.deepEqual(await createBilibiliSource(browser({ kind: "empty" }))(reportDate, reportTime), {
		kind: "empty",
		reason: "近 14 天没有符合主题的视频。",
	});
});

test("rejects cards with missing BVID, uploader, duration, or publication evidence", () => {
	const base = {
		href: "https://www.bilibili.com/video/BV1ab411c7mD",
		title: "Agent",
		uploader: "研究员",
		duration: "18:42",
		published: "12-03",
		description: "",
	};
	assert.equal(bilibiliVideoFromCard({ ...base, href: "https://www.bilibili.com/video/av123" }, reportDate, reportTime), undefined);
	assert.equal(bilibiliVideoFromCard({ ...base, uploader: " " }, reportDate, reportTime), undefined);
	assert.equal(bilibiliVideoFromCard({ ...base, duration: "" }, reportDate, reportTime), undefined);
	assert.equal(bilibiliVideoFromCard({ ...base, published: "两周前" }, reportDate, reportTime), undefined);
});

function browser(result: Awaited<ReturnType<BilibiliBrowserClient["search"]>>): BilibiliBrowserClient {
	return {
		search: async () => result,
		openLogin: async () => {},
		isLoggedIn: async () => false,
		close: async () => {},
	};
}

function video(bvid: string, publishedAt: string): BilibiliVideo {
	return {
		bvid,
		title: `Agent ${bvid}`,
		uploader: "研究员",
		duration: "18:42",
		url: `https://www.bilibili.com/video/${bvid}`,
		publishedAt,
		description: "架构与源码拆解",
	};
}
