// Builds a compact, evidence-linked index over approved long-term memories.

import type { TaskKind } from "./context-engine.ts";
import type { MemoryEntry } from "./long-term-memory.ts";

export type MemorySummaryScope = { projectId: string | null; taskKind: TaskKind | null };
export type MemorySummaryEntry = Pick<MemoryEntry, "id" | "version" | "kind" | "projectId" | "taskKind" | "title"> & {
	excerpt: string;
};
export type MemorySummary = {
	scope: MemorySummaryScope;
	memoryIndexVersion: number;
	generatedAt: number;
	totalCount: number;
	includedCount: number;
	omittedCount: number;
	entries: MemorySummaryEntry[];
	text: string;
};

const MAX_SUMMARY_ENTRIES = 80;
const MAX_SUMMARY_TEXT_CHARACTERS = 12_000;
const MAX_EXCERPT_CHARACTERS = 160;
const SUMMARY_OMISSION_RESERVE = 64;

/** Creates a compact index that links every excerpt to its source memory version. */
export function createMemorySummary(
	scope: MemorySummaryScope,
	memoryIndexVersion: number,
	generatedAt: number,
	totalCount: number,
	memories: readonly MemoryEntry[],
): MemorySummary {
	const entries: MemorySummaryEntry[] = [];
	const lines = ["记忆摘要 · 索引版本 " + memoryIndexVersion + " · 共 " + totalCount + " 条"];
	let textLength = lines[0].length;
	for (const memory of memories) {
		if (entries.length === MAX_SUMMARY_ENTRIES) break;
		const excerpt = memory.content.length > MAX_EXCERPT_CHARACTERS
			? memory.content.slice(0, MAX_EXCERPT_CHARACTERS) + "…"
			: memory.content;
		const line = "- [" + memory.kind + " " + memory.id + "@v" + memory.version + "] " +
			memory.title + "：" + excerpt;
		if (textLength + line.length + 1 > MAX_SUMMARY_TEXT_CHARACTERS - SUMMARY_OMISSION_RESERVE) break;
		entries.push({
			id: memory.id,
			version: memory.version,
			kind: memory.kind,
			projectId: memory.projectId,
			taskKind: memory.taskKind,
			title: memory.title,
			excerpt,
		});
		lines.push(line);
		textLength += line.length + 1;
	}
	const omittedCount = totalCount - entries.length;
	if (omittedCount > 0) lines.push("- 其余 " + omittedCount + " 条记忆未展开。");
	return {
		scope,
		memoryIndexVersion,
		generatedAt,
		totalCount,
		includedCount: entries.length,
		omittedCount,
		entries,
		text: lines.join("\n"),
	};
}
