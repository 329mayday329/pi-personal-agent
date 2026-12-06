// Exposes the simulated suite as bounded read-only repository or memory tools.

import type { TaskCategory, PinnedSourceSnapshot } from "./agent-task-evaluator.ts";
import {
	MEMORY_READ,
	MEMORY_SEARCH,
	REPO_READ,
	REPO_SEARCH,
	type ToolOutput,
	type TurnTools,
	toolError,
} from "./runtime-tools.ts";

const MAX_SEARCH_MATCHES = 30;
const MAX_READ_LINES = 150;
const MEMORY_ID = "simulated-project-architecture";

/** Creates only the read-only tools needed by one simulated benchmark task. */
export function createAgentTaskBenchmarkTools(
	category: TaskCategory,
	snapshot: PinnedSourceSnapshot,
): TurnTools {
	if (category === "cross-session-memory") {
		return { names: [MEMORY_SEARCH, MEMORY_READ], invoke: (name, args) => invokeMemory(name, args, snapshot) };
	}
	return { names: [REPO_SEARCH, REPO_READ], invoke: (name, args) => invokeRepository(name, args, snapshot) };
}

async function invokeRepository(name: string, args: unknown, snapshot: PinnedSourceSnapshot): Promise<ToolOutput> {
	const record = recordOf(args);
	if (record === undefined) return toolError("无效的工具参数。");
	if (name === REPO_SEARCH) {
		const query = record.query;
		if (typeof query !== "string" || query.trim() === "" || query.length > 120) {
			return toolError("搜索内容必须是 1 至 120 个字符。");
		}
		const matches: string[] = [];
		for (const [path, content] of snapshot.files) {
			for (const [index, line] of content.split(/\r?\n/).entries()) {
				if (!line.toLowerCase().includes(query.toLowerCase())) continue;
				matches.push(`${path}:${index + 1}: ${line.trim().slice(0, 240)}`);
				if (matches.length === MAX_SEARCH_MATCHES) return { text: matches.join("\n") };
			}
		}
		return { text: matches.length === 0 ? "未找到匹配的源码。" : matches.join("\n") };
	}
	if (name === REPO_READ) {
		const path = record.path;
		const startLine = record.startLine;
		const endLine = record.endLine;
		if (typeof path !== "string" || typeof startLine !== "number" || typeof endLine !== "number" ||
			!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine ||
			endLine - startLine >= MAX_READ_LINES) {
			return toolError("请提供相对路径及不超过 150 行的有效范围。");
		}
		const content = snapshot.files.get(path);
		if (content === undefined) return toolError("source_unavailable");
		const lines = content.split(/\r?\n/).slice(startLine - 1, endLine);
		return { text: [path, ...lines.map((line, index) => `${startLine + index}: ${line}`)].join("\n") };
	}
	return toolError("此任务未授权该工具。");
}

async function invokeMemory(name: string, args: unknown, snapshot: PinnedSourceSnapshot): Promise<ToolOutput> {
	const record = recordOf(args);
	if (record === undefined) return toolError("无效的工具参数。");
	if (name === MEMORY_SEARCH) {
		const query = record.query;
		if (typeof query !== "string" || query.trim() === "" || query.length > 120) {
			return toolError("搜索内容必须是 1 至 120 个字符。");
		}
		const memory = snapshot.files.get("docs/project-memory.md");
		if (memory === undefined) return { text: "没有匹配的记忆主题。" };
		const normalizedMemory = memory.toLowerCase();
		const queryTerms = query.toLowerCase().split(/\s+/);
		if (queryTerms.some((term) => !normalizedMemory.includes(term))) {
			return { text: "没有匹配的记忆主题。" };
		}
		return { text: JSON.stringify({ id: MEMORY_ID, version: 1, kind: "semantic", title: "simulated-shortlink-main 架构", excerpt: memory.slice(0, 160) }) };
	}
	if (name === MEMORY_READ) {
		const memoryId = record.memoryId;
		const version = record.version;
		if (memoryId !== MEMORY_ID || version !== 1) return toolError("记忆索引中没有此 ID 和版本。");
		const memory = snapshot.files.get("docs/project-memory.md");
		if (memory === undefined) return toolError("source_unavailable");
		return { text: ["记忆 ID: simulated-project-architecture@1", "来源: docs/project-memory.md", ...memory.split(/\r?\n/).map((line, index) => `${index + 1}: ${line}`)].join("\n") };
	}
	return toolError("此任务未授权该工具。");
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: undefined;
}
