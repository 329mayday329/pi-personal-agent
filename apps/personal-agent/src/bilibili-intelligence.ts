// Searches Bilibili's public web results in a persistent, read-only browser profile.

import type { BilibiliBrowserClient, BilibiliVideo, BilibiliSource, SourceResult } from "./daily-intelligence.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export type BilibiliSearchCard = {
	href: string;
	title: string;
	uploader: string;
	duration: string;
	published: string;
	description: string;
};

/** Creates a Bilibili source that keeps only videos published in the last 14 days. */
export function createBilibiliSource(browser: BilibiliBrowserClient): BilibiliSource {
	return async (date, now) => {
		const result = await browser.search(date, now);
		if (result.kind === "login_required") return { kind: "login_required", reason: "B 站需要登录，请在 Web 页面打开登录窗口并手动登录。" };
		if (result.kind === "empty") return { kind: "empty", reason: "近 14 天没有符合主题的视频。" };
		const cutoff = now - 14 * DAY_MS;
		const videos = new Map<string, BilibiliVideo>();
		for (const video of result.items) {
			const published = Date.parse(video.publishedAt);
			if (published >= cutoff && published <= now) videos.set(video.bvid, video);
		}
		const recent = [...videos.values()].sort((first, second) => Date.parse(second.publishedAt) - Date.parse(first.publishedAt));
		return recent.length === 0
			? { kind: "empty", reason: "近 14 天没有符合主题的视频。" }
			: { kind: "ready", items: recent };
	};
}

/** Converts a search card into a video record, rejecting cards without required metadata. */
export function bilibiliVideoFromCard(card: BilibiliSearchCard, date: string, now: number): BilibiliVideo | undefined {
	const bvid = /\/video\/(BV[0-9A-Za-z]+)/.exec(card.href)?.[1];
	const published = publishedAt(card.published, date, now);
	if (bvid === undefined || card.title.trim() === "" || card.uploader.trim() === "" || card.duration.trim() === "" || published === undefined) {
		return undefined;
	}
	return {
		bvid,
		title: card.title.trim(),
		uploader: card.uploader.trim(),
		duration: card.duration.trim(),
		url: `https://www.bilibili.com/video/${bvid}`,
		publishedAt: new Date(published).toISOString(),
		description: card.description.trim(),
	};
}

function publishedAt(value: string, date: string, now: number): number | undefined {
	const reference = Date.parse(`${date}T09:00:00+08:00`);
	const relative = /^(\d+)\s*(秒|分钟|小时|天)前$/.exec(value.trim());
	if (relative !== null) {
		const amount = Number(relative[1]);
		const unitMs = relative[2] === "秒" ? 1000 : relative[2] === "分钟" ? 60_000 : relative[2] === "小时" ? 3_600_000 : DAY_MS;
		return now - amount * unitMs;
	}
	if (value.includes("刚刚")) return now;
	const yesterday = /^(昨天|前天)(?:\s+(\d{1,2}):(\d{2}))?$/.exec(value.trim());
	if (yesterday !== null) {
		const local = new Date(reference + SHANGHAI_OFFSET_MS);
		const daysAgo = yesterday[1] === "昨天" ? 1 : 2;
		const hour = yesterday[2] === undefined ? 9 : Number(yesterday[2]);
		const minute = yesterday[3] === undefined ? 0 : Number(yesterday[3]);
		return localTimestamp(local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate() - daysAgo, hour, minute);
	}
	const explicit = /^(?:(\d{4})[-/.])?(\d{1,2})[-/.](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(value.trim());
	if (explicit === null) return undefined;
	let year = explicit[1] === undefined ? Number(date.slice(0, 4)) : Number(explicit[1]);
	const month = Number(explicit[2]);
	const day = Number(explicit[3]);
	const currentMonth = Number(date.slice(5, 7));
	const currentDay = Number(date.slice(8, 10));
	if (explicit[1] === undefined && (month > currentMonth || (month === currentMonth && day > currentDay))) year--;
	const hour = explicit[4] === undefined ? 12 : Number(explicit[4]);
	const minute = explicit[5] === undefined ? 0 : Number(explicit[5]);
	return localTimestamp(year, month, day, hour, minute);
}

function localTimestamp(year: number, month: number, day: number, hour: number, minute: number): number | undefined {
	const timestamp = Date.UTC(year, month - 1, day, hour, minute) - SHANGHAI_OFFSET_MS;
	const local = new Date(timestamp + SHANGHAI_OFFSET_MS);
	if (local.getUTCFullYear() !== year || local.getUTCMonth() + 1 !== month || local.getUTCDate() !== day) return undefined;
	return timestamp;
}
