// Scores recent videos with explicit, reproducible evidence dimensions.

import type { BilibiliDimensionScores, BilibiliVideo, ScoredBilibiliVideo } from "./daily-intelligence.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Scores one video across the five configured recommendation dimensions. */
export function scoreBilibiliVideo(video: BilibiliVideo, now: number): Omit<ScoredBilibiliVideo, "recommendation"> {
	const text = `${video.title} ${video.description}`.toLowerCase();
	const dimensions: BilibiliDimensionScores = {
		topicRelevance: topicScore(video.title.toLowerCase(), text),
		technicalDepth: markerScore(text, ["架构", "源码", "原理", "解析", "实现", "workflow", "memory", "tool", "agent loop"], 25, 5),
		reproducibility: markerScore(text, ["github", "代码", "实战", "部署", "复现", "demo", "项目", "教程", "构建"], 20, 5),
		evidenceQuality: evidenceScore(text, video.description),
		timelinessAndUsefulness: timelinessScore(text, Date.parse(video.publishedAt), now),
	};
	const rationale = [
		`主题相关度 ${dimensions.topicRelevance}/30：${topicReason(text)}`,
		`技术深度 ${dimensions.technicalDepth}/25：${markerReason(text, ["架构", "源码", "原理", "解析", "实现", "workflow", "memory", "tool", "agent loop"])}`,
		`可复现性 ${dimensions.reproducibility}/20：${markerReason(text, ["github", "代码", "实战", "部署", "复现", "demo", "项目", "教程", "构建"])}`,
		`证据质量 ${dimensions.evidenceQuality}/15：${evidenceReason(text, video.description)}`,
		`时效和实用性 ${dimensions.timelinessAndUsefulness}/10：${timelinessReason(text, Date.parse(video.publishedAt), now)}`,
	];
	return { ...video, score: Object.values(dimensions).reduce((sum, value) => sum + value, 0), dimensions, rationale };
}

function topicScore(title: string, text: string): number {
	const keywords = ["agent", "智能体", "mcp", "大模型", "ai", "llm", "记忆", "工具编排"];
	const titleKeywords = keywords.filter((keyword) => title.includes(keyword)).length;
	const allKeywords = keywords.filter((keyword) => text.includes(keyword)).length;
	return Math.min(30, Math.min(20, titleKeywords * 10) + Math.min(10, allKeywords * 2));
}

function markerScore(text: string, markers: string[], maximum: number, perMarker: number): number {
	return Math.min(maximum, markers.filter((marker) => text.includes(marker)).length * perMarker);
}

function evidenceScore(text: string, description: string): number {
	const sourceMarkers = ["论文", "文档", "基准", "benchmark", "测评", "对比", "github", "源码", "演示"];
	const markerPoints = Math.min(10, sourceMarkers.filter((marker) => text.includes(marker)).length * 3);
	return Math.min(15, markerPoints + (description.trim().length >= 120 ? 5 : description.trim().length >= 40 ? 3 : 0));
}

function timelinessScore(text: string, publishedAt: number, now: number): number {
	const ageInDays = Math.max(0, (now - publishedAt) / DAY_MS);
	const recencyPoints = Math.max(0, 5 - Math.floor(ageInDays / 3));
	const usefulnessMarkers = ["实战", "部署", "优化", "开发", "项目", "应用", "教程", "生产"];
	const usefulnessPoints = Math.min(5, usefulnessMarkers.filter((marker) => text.includes(marker)).length);
	return Math.min(10, recencyPoints + usefulnessPoints);
}

function topicReason(text: string): string {
	return `${countTerms(text, ["agent", "智能体", "mcp", "大模型", "ai", "llm", "记忆", "工具编排"])} 个相关关键词`;
}

function markerReason(text: string, markers: string[]): string {
	const found = markers.filter((marker) => text.includes(marker));
	return found.length === 0 ? "标题和简介未检测到对应证据词" : `检测到 ${found.join("、")}`;
}

function evidenceReason(text: string, description: string): string {
	const markers = ["论文", "文档", "基准", "benchmark", "测评", "对比", "github", "源码", "演示"];
	const found = markers.filter((marker) => text.includes(marker));
	return `${found.length === 0 ? "未检测到来源证据词" : `来源线索：${found.join("、")}`}，简介 ${description.trim().length} 字`;
}

function timelinessReason(text: string, publishedAt: number, now: number): string {
	const ageInDays = Math.max(0, Math.floor((now - publishedAt) / DAY_MS));
	const markers = ["实战", "部署", "优化", "开发", "项目", "应用", "教程", "生产"];
	const found = markers.filter((marker) => text.includes(marker));
	return `发布 ${ageInDays} 天，${found.length === 0 ? "未检测到实用场景词" : `包含 ${found.join("、")}`}`;
}

function countTerms(text: string, terms: string[]): number {
	return terms.filter((term) => text.includes(term)).length;
}
