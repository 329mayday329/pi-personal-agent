// Searches recent public AI and agent repositories through GitHub's REST API.

import type { GitHubProject, GitHubSource, SourceResult } from "./daily-intelligence.ts";
import { shanghaiDate } from "./daily-intelligence-date.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const API_VERSION = "2026-03-10";

type Repository = {
	fullName: string;
	url: string;
	createdAt: number;
	pushedAt: number;
	description: string;
	topics: string[];
};

/** Creates a GitHub source that selects up to three recently active projects. */
export function createGitHubSource(fetcher: typeof fetch = fetch): GitHubSource {
	return async (date) => {
		const now = Date.parse(`${date}T09:00:00+08:00`);
		const since = now - 7 * DAY_MS;
		const sinceDate = new Date(since).toISOString().slice(0, 10);
		const url = new URL("https://api.github.com/search/repositories");
		url.searchParams.set("q", `(AI OR agent OR MCP OR LLM OR memory OR orchestration) pushed:>=${sinceDate} in:name,description,readme`);
		url.searchParams.set("sort", "updated");
		url.searchParams.set("order", "desc");
		url.searchParams.set("per_page", "30");
		try {
			const response = await fetcher(url, { headers: githubHeaders() });
			if (!response.ok) return { kind: "failed", reason: `GitHub API 返回 HTTP ${response.status}。` };
			const repositories = repositoriesOf(await response.json());
			if (repositories === undefined) return { kind: "failed", reason: "GitHub 返回的数据格式无效。" };
			const recent = repositories.filter((repository) => repository.createdAt >= since || repository.pushedAt >= since);
			const projects = await Promise.all(recent.slice(0, 3).map((repository) => projectOf(repository, fetcher)));
			return projects.length === 0
				? { kind: "empty", reason: "近 7 天没有符合主题的公开项目。" }
				: { kind: "ready", items: projects };
		} catch {
			return { kind: "failed", reason: "GitHub 搜索暂时不可用。" };
		}
	};
}

function githubHeaders(): Record<string, string> {
	return {
		accept: "application/vnd.github+json",
		"x-github-api-version": API_VERSION,
		"user-agent": "pi-personal-agent",
	};
}

async function projectOf(repository: Repository, fetcher: typeof fetch): Promise<GitHubProject> {
	const [owner, name] = repository.fullName.split("/");
	const commitsUrl = new URL(
		`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits`,
	);
	commitsUrl.searchParams.set("per_page", "1");
	let recentChange = `最近代码推送：${shanghaiDate(repository.pushedAt)}`;
	try {
		const response = await fetcher(commitsUrl, { headers: githubHeaders() });
		if (response.ok) {
			const commit = latestCommitOf(await response.json());
			if (commit !== undefined) {
				recentChange = `${shanghaiDate(commit.committedAt)}：${commit.message}`;
			}
		}
	} catch {
		// A missing commit detail does not discard an otherwise useful repository result.
	}
	return {
		name: repository.fullName,
		url: repository.url,
		updatedAt: shanghaiDate(repository.pushedAt),
		recentChange,
		reason: projectReason(repository),
		reference: projectReference(repository),
	};
}

function projectReason(repository: Repository): string {
	const subject = repository.topics.length > 0 ? repository.topics.join("、") : repository.description;
	return subject.length > 180 ? `${subject.slice(0, 177)}…` : subject || "仓库名称与近期活动符合 AI / Agent 搜索主题。";
}

function projectReference(repository: Repository): string {
	const subject = `${repository.fullName} ${repository.description} ${repository.topics.join(" ")}`.toLowerCase();
	if (/memory|记忆|context|上下文/.test(subject)) return "可参考其记忆存储、检索或上下文组织方式。";
	if (/mcp|tool|工具|workflow|orchestrat/.test(subject)) return "可参考其 MCP 接入、工具路由或工作流编排方式。";
	return "可对照其 Agent 架构、任务执行流程和项目实现方式。";
}

function repositoriesOf(value: unknown): Repository[] | undefined {
	if (!isRecord(value) || !Array.isArray(value.items)) return undefined;
	const repositories: Repository[] = [];
	for (const item of value.items) {
		if (!isRecord(item) || typeof item.full_name !== "string" || typeof item.html_url !== "string" ||
			typeof item.created_at !== "string" || typeof item.pushed_at !== "string" ||
			(item.description !== null && typeof item.description !== "string") ||
			(item.topics !== undefined && (!Array.isArray(item.topics) || !item.topics.every((topic) => typeof topic === "string"))) ||
			typeof item.fork !== "boolean") continue;
		if (item.fork) continue;
		const createdAt = Date.parse(item.created_at);
		const pushedAt = Date.parse(item.pushed_at);
		if (Number.isNaN(createdAt) || Number.isNaN(pushedAt)) continue;
		repositories.push({
			fullName: item.full_name,
			url: item.html_url,
			createdAt,
			pushedAt,
			description: typeof item.description === "string" ? item.description : "",
			topics: item.topics === undefined ? [] : item.topics as string[],
		});
	}
	return repositories;
}

function latestCommitOf(value: unknown): { message: string; committedAt: number } | undefined {
	if (!Array.isArray(value) || value.length === 0) return undefined;
	const first = value[0];
	if (!isRecord(first) || !isRecord(first.commit) || typeof first.commit.message !== "string" ||
		!isRecord(first.commit.committer) || typeof first.commit.committer.date !== "string") return undefined;
	const committedAt = Date.parse(first.commit.committer.date);
	if (Number.isNaN(committedAt)) return undefined;
	const message = first.commit.message.replaceAll(/\s+/g, " ").trim();
	return { message: message.length > 180 ? `${message.slice(0, 177)}…` : message, committedAt };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
