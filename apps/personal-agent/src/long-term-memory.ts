// Stores owner-confirmed memory and retrieves it for the current task scope.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TaskKind } from "./context-engine.ts";
import type { MemoryRanking } from "./harness-profile.ts";

export type MemoryKind = "preference" | "project_fact" | "task_progress" | "delivered_result";
export type MemoryDraft = {
	kind: MemoryKind;
	projectId: string | null;
	taskKind: TaskKind | null;
	title: string;
	content: string;
	source: string;
};
export type MemoryEntry = MemoryDraft & { id: string; version: number; updatedAt: number };
export type MemoryReference = Pick<MemoryEntry, "id" | "version">;
export type MemorySelection = { entry: MemoryEntry; reasons: string[] };

const SELECT = "id, version, kind, project_id AS projectId, task_kind AS taskKind, title, content, source, updated_at AS updatedAt";

export class LongTermMemory {
	readonly #db: DatabaseSync;

	constructor(db: DatabaseSync) {
		this.#db = db;
		db.exec(`
			CREATE TABLE IF NOT EXISTS memories (
				id TEXT PRIMARY KEY, version INTEGER NOT NULL, kind TEXT NOT NULL, project_id TEXT,
				task_kind TEXT, title TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL, updated_at INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS memory_scope ON memories(project_id, task_kind, updated_at);
		`);
	}

	recent(): MemoryEntry[] {
		return this.#db.prepare(`SELECT ${SELECT} FROM memories ORDER BY updated_at DESC, rowid DESC LIMIT 100`)
			.all() as MemoryEntry[];
	}

	add(draft: MemoryDraft, now: number): MemoryEntry {
		const id = randomUUID();
		const { kind, projectId, taskKind, title, content, source } = draft;
		this.#db.prepare(`
			INSERT INTO memories (id, version, kind, project_id, task_kind, title, content, source, updated_at)
			VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)
		`).run(id, kind, projectId, taskKind, title, content, source, now);
		return { ...draft, id, version: 1, updatedAt: now };
	}

	update(id: string, version: number, draft: MemoryDraft, now: number): MemoryEntry | undefined {
		const { kind, projectId, taskKind, title, content, source } = draft;
		return this.#db.prepare(`
			UPDATE memories SET version = version + 1, kind = ?, project_id = ?, task_kind = ?,
				title = ?, content = ?, source = ?, updated_at = ?
			WHERE id = ? AND version = ? RETURNING ${SELECT}
		`).get(kind, projectId, taskKind, title, content, source, now, id, version) as MemoryEntry | undefined;
	}

	delete(id: string): boolean {
		return this.#db.prepare("DELETE FROM memories WHERE id = ?").run(id).changes !== 0;
	}

	retrieve(taskKind: TaskKind, projectId: string | undefined, message: string, ranking?: MemoryRanking): MemorySelection[] {
		const candidates = this.#db.prepare(`
			SELECT ${SELECT} FROM memories
			WHERE (project_id IS NULL OR project_id = ?) AND (task_kind IS NULL OR task_kind = ?)
			ORDER BY (project_id IS NOT NULL) DESC, (task_kind IS NOT NULL) DESC, updated_at DESC, rowid DESC LIMIT 60
		`).all(projectId ?? null, taskKind) as MemoryEntry[];
		const query = message.toLowerCase();
		const terms = query.match(/[a-z0-9_]{2,}/g)?.slice(0, 30) ?? [];
		const contextTerms = ranking === "source-first"
			? query.match(/[a-z0-9_]{2,}|\p{Script=Han}{2}/gu)?.slice(0, 30) ?? []
			: [];
		return candidates
			.map((entry) => {
				const title = entry.title.toLowerCase();
				const matches = query.includes(title) || terms.some((term) => title.includes(term));
				const scoped = entry.projectId !== null;
				const task = entry.taskKind !== null;
				const preferred = entry.kind === "preference" || entry.kind === "task_progress";
				const content = contextTerms.length === 0 ? "" : entry.content.toLowerCase();
				const contentMatches = contextTerms.some((term) => content.includes(term));
				const sourced = ranking === "source-first" && entry.kind === "project_fact" && entry.source !== "";
				const score = Number(scoped) * 4 + Number(task) * 2 + Number(preferred) + Number(matches) * 4 +
					Number(sourced) * 6 + Number(contentMatches) * 4;
				const reasons = [scoped ? "same_project" : "global", ...(task ? ["same_task"] : []),
					...(matches ? ["title_match"] : []), ...(preferred ? ["priority_kind"] : []),
					...(sourced ? ["source_evidence"] : []), ...(contentMatches ? ["content_match"] : [])];
				return { entry, score, matches, reasons };
			})
			.filter(({ entry, matches }) => entry.kind !== "delivered_result" || matches)
			.sort((left, right) => right.score - left.score)
			.slice(0, 6)
			.map(({ entry, reasons }) => ({ entry, reasons }));
	}
}

export function memoryDraftOf(value: unknown): MemoryDraft | undefined {
	if (value === null || typeof value !== "object" || !("kind" in value) ||
		(value.kind !== "preference" && value.kind !== "project_fact" && value.kind !== "task_progress" &&
			value.kind !== "delivered_result")) return undefined;
	const projectId = "projectId" in value ? value.projectId : null;
	const taskKind = "taskKind" in value ? value.taskKind : null;
	const source = "source" in value ? value.source : "";
	if (
		(projectId !== null && (typeof projectId !== "string" || projectId.trim() === "" || projectId.length > 512)) ||
		(projectId === null && value.kind !== "preference") ||
		(taskKind !== null && taskKind !== "conversation" && taskKind !== "java-research" && taskKind !== "repo-research" && taskKind !== "calendar") ||
		!("title" in value) || typeof value.title !== "string" || value.title.trim() === "" || value.title.length > 120 ||
		!("content" in value) || typeof value.content !== "string" || value.content.trim() === "" || value.content.length > 1000 ||
		typeof source !== "string" || source.length > 300
	) return undefined;
	return { kind: value.kind, projectId: projectId?.trim() ?? null, taskKind, title: value.title.trim(),
		content: value.content.trim(), source: source.trim() };
}
