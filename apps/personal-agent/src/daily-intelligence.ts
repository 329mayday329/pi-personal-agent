// Collects independent sources and renders a persistent daily intelligence report.

import type { DailyIntelligenceStore } from "./daily-intelligence-store.ts";

export type GitHubProject = {
	name: string;
	url: string;
	updatedAt: string;
	recentChange: string;
	reason: string;
	reference: string;
};

export type BilibiliVideo = {
	bvid: string;
	title: string;
	uploader: string;
	duration: string;
	url: string;
	publishedAt: string;
	description: string;
};

export type BilibiliBrowserSearchResult =
	| { kind: "ready"; items: BilibiliVideo[] }
	| { kind: "empty" }
	| { kind: "login_required" };

export type BilibiliBrowserClient = {
	search(date: string, now: number): Promise<BilibiliBrowserSearchResult>;
	openLogin(): Promise<void>;
	isLoggedIn(): Promise<boolean>;
	close(): Promise<void>;
};

export type SourceResult<T> =
	| { kind: "ready"; items: T[] }
	| { kind: "empty"; reason: string }
	| { kind: "login_required"; reason: string }
	| { kind: "failed"; reason: string };

export type DailyIntelligenceReport = {
	date: string;
	generatedAt: number;
	threshold: number;
	github: SourceResult<GitHubProject>;
	bilibili: SourceResult<BilibiliVideo>;
};

export type GitHubSource = (date: string) => Promise<SourceResult<GitHubProject>>;
export type BilibiliSource = (date: string, now: number) => Promise<SourceResult<BilibiliVideo>>;

export class DailyIntelligence {
	readonly #store: DailyIntelligenceStore;
	readonly #github: GitHubSource;
	readonly #bilibili: BilibiliSource;

	constructor(store: DailyIntelligenceStore, github: GitHubSource, bilibili: BilibiliSource) {
		this.#store = store;
		this.#github = github;
		this.#bilibili = bilibili;
	}

	async run(date: string, now: number): Promise<string> {
		const [githubResult, bilibiliResult] = await Promise.allSettled([
			this.#github(date),
			this.#bilibili(date, now),
		]);
		const report: DailyIntelligenceReport = {
			date,
			generatedAt: now,
			threshold: this.#store.threshold(),
			github: githubResult.status === "fulfilled"
				? githubResult.value
				: { kind: "failed", reason: "GitHub 搜索失败。" },
			bilibili: bilibiliResult.status === "fulfilled"
				? bilibiliResult.value
				: { kind: "failed", reason: "B 站搜索失败。" },
		};
		this.#store.save(report);
		return renderDailyIntelligenceReport(report);
	}
}

/** Renders the two source sections and any eligible viewing reminders. */
export function renderDailyIntelligenceReport(report: DailyIntelligenceReport): string {
	const lines = [`每日 AI / Agent 情报日报 · ${report.date}`, `视频观看提醒阈值：${report.threshold} 分`];
	lines.push("", "GitHub 项目");
	if (report.github.kind === "ready") {
		for (const project of report.github.items) {
			lines.push(`- ${project.name}：${project.url}`, `  更新：${project.recentChange}`, `  推荐理由：${project.reason}`, `  项目参考：${project.reference}`);
		}
	} else lines.push(report.github.reason);
	lines.push("", "B 站视频");
	if (report.bilibili.kind === "ready") {
		for (const video of report.bilibili.items.slice(0, 3)) {
			lines.push(`- ${video.title} · ${video.uploader} · ${video.duration} · ${video.publishedAt} · ${video.url}`);
		}
	} else lines.push(report.bilibili.reason);
	return lines.join("\n");
}
