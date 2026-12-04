// Collects independent sources and renders a persistent daily intelligence report.

import type { DailyIntelligenceStore } from "./daily-intelligence-store.ts";
import { scoreBilibiliVideo } from "./bilibili-scoring.ts";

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

export type BilibiliDimensionScores = {
	topicRelevance: number;
	technicalDepth: number;
	reproducibility: number;
	evidenceQuality: number;
	timelinessAndUsefulness: number;
};

export type BilibiliRecommendation = "new" | "already_sent" | "below_threshold";

export type ScoredBilibiliVideo = BilibiliVideo & {
	score: number;
	dimensions: BilibiliDimensionScores;
	rationale: string[];
	recommendation: BilibiliRecommendation;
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
	bilibili: SourceResult<ScoredBilibiliVideo>;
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
		const saved = this.#store.get(date);
		if (saved !== undefined) return renderDailyIntelligenceReport(saved);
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
				? scoreVideos(bilibiliResult.value, this.#store.threshold(), this.#store.remindedBvids(now - 30 * 24 * 60 * 60 * 1000), now)
				: { kind: "failed", reason: "B 站搜索失败。" },
		};
		this.#store.save(report);
		return renderDailyIntelligenceReport(report);
	}
}

/** Renders the two source sections and any eligible viewing reminders. */
export function renderDailyIntelligenceReport(report: DailyIntelligenceReport): string {
	const lines = [`每日 AI / Agent 情报日报 · ${report.date}`, `视频观看提醒阈值：${report.threshold} 分`];
	if (report.bilibili.kind === "ready") {
		const reminders = report.bilibili.items.filter((video) => video.recommendation === "new");
		if (reminders.length > 0) {
			lines.push("", "推荐观看");
			for (const video of reminders) lines.push(`- ${video.title} · ${video.score} 分 · ${video.url}`);
		}
	}
	lines.push("", "GitHub 项目");
	if (report.github.kind === "ready") {
		for (const project of report.github.items) {
			lines.push(`- ${project.name}：${project.url}`, `  更新：${project.recentChange}`, `  推荐理由：${project.reason}`, `  项目参考：${project.reference}`);
		}
	} else lines.push(report.github.reason);
	lines.push("", "B 站视频");
	if (report.bilibili.kind === "ready") {
		for (const video of report.bilibili.items) {
			const label = video.recommendation === "new" ? "推荐观看" : video.recommendation === "already_sent" ? "近 30 天已提醒" : "未达提醒阈值";
			lines.push(`- ${video.title} · ${video.uploader} · ${video.duration} · ${video.publishedAt} · ${video.url}`);
			lines.push(`  ${video.score}/100 分（${label}）：主题 ${video.dimensions.topicRelevance}/30，技术深度 ${video.dimensions.technicalDepth}/25，可复现性 ${video.dimensions.reproducibility}/20，证据质量 ${video.dimensions.evidenceQuality}/15，时效和实用性 ${video.dimensions.timelinessAndUsefulness}/10`);
			for (const rationale of video.rationale) lines.push(`  - ${rationale}`);
		}
	} else lines.push(report.bilibili.reason);
	return lines.join("\n");
}

function scoreVideos(
	result: SourceResult<BilibiliVideo>,
	threshold: number,
	remindedBvids: Set<string>,
	now: number,
): SourceResult<ScoredBilibiliVideo> {
	if (result.kind !== "ready") return result;
	const scored = result.items.map((video) => scoreBilibiliVideo(video, now));
	scored.sort((first, second) => second.score - first.score || Date.parse(second.publishedAt) - Date.parse(first.publishedAt));
	return {
		kind: "ready",
		items: scored.slice(0, 3).map((video) => ({
			...video,
			recommendation: video.score < threshold ? "below_threshold" : remindedBvids.has(video.bvid) ? "already_sent" : "new",
		})),
	};
}
