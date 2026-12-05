// Runs three isolated context variants against a human-authored, pinned Java task set.

import { randomUUID } from "node:crypto";
import { contextFor, withMemories } from "./context-engine.ts";
import { DEFAULT_MEMORY_TOKEN_BUDGET, type JavaResearchPreferences, type MemoryRanking } from "./harness-profile.ts";
import { taskFingerprint } from "./run-trace.ts";
import type { LongTermMemory, MemoryRetrievalOptions } from "./long-term-memory.ts";
import type { EvaluationModel, EvaluationRuntime } from "./pi-runtime.ts";
import type { ModelUsage } from "./runtime-tools.ts";
import type { JavaSource, ToolRouter } from "./tool-router.ts";

type ExpectedFact = { answerText: string; path: string; line: number; sourceText: string };
type BenchmarkTask = { id: string; message: string; sources: string[]; expected: ExpectedFact[] };
export type ResearchTaskKind = "java-research" | "repo-research";
export type ExperimentInput = EvaluationModel & {
	taskKind: ResearchTaskKind; projectId: string; revision: string; repetitions: number; tasks: BenchmarkTask[];
};
type Group = "baseline" | "memory" | "candidate";
type TaskResult = {
	group: Group; expected: number; factHits: number; evidenceHits: number; extraCitations: number;
	success: boolean; elapsedMs: number; tokens: number | null; costUsd: number | null;
};
export type ContextExperiment = {
	id: string; revision: string; provider: string; model: string; toolBudget: 0; repetitions: number;
	tasks: { id: string; repetitions: { repetition: number; results: TaskResult[] }[] }[];
};

const ARM_ORDER: readonly Group[] = ["baseline", "memory", "candidate"];
const MAX_EXPERIMENT_TASKS = 30;
const MAX_REPETITIONS = 5;
export const REPLY_FORMAT = "用简短事实句回答，每行一条，每条以 [仓库相对路径:行号] 标注证据。";

export function contextExperimentOf(value: unknown, taskKind: ResearchTaskKind = "java-research"): ExperimentInput | undefined {
	const record = objectOf(value);
	const repetitions = record?.repetitions === undefined ? 1 : record.repetitions;
	if (record === undefined || !projectIdOf(record.projectId) || typeof record.revision !== "string" ||
		!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(record.revision) || !modelIdentifier(record.provider) ||
		!modelIdentifier(record.model) || !Array.isArray(record.tasks) || record.tasks.length < 3 || record.tasks.length > MAX_EXPERIMENT_TASKS ||
		(record.taskKind !== undefined && record.taskKind !== taskKind) || typeof repetitions !== "number" ||
		!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > MAX_REPETITIONS ||
		(taskKind !== "java-research" && record.repetitions !== undefined)) return undefined;
	const sourceKind = taskKind === "java-research" ? "java" : "repository";
	const tasks: BenchmarkTask[] = [];
	const sourcePath = (path: unknown): path is string =>
		typeof path === "string" && path.length <= 300 &&
		(sourceKind === "java" ? path.endsWith(".java") : /\.(?:java|kt|py|ts|tsx|js|mjs|jsx|go|rs|cs|c|cpp|h|md)$/i.test(path)) &&
		path.split("/").every((segment) => segment !== "." && segment !== ".." && /^[\p{L}\p{N}_.$-]+$/u.test(segment) &&
			(sourceKind === "java" || (!segment.startsWith(".") && segment !== "node_modules")));
	const ids = new Set<string>();
	const fingerprints = new Set<string>();
	for (const raw of record.tasks as unknown[]) {
		const task = objectOf(raw);
		if (task === undefined || !modelIdentifier(task.id) || !boundedText(task.message, 2_000) ||
			!Array.isArray(task.sources) || task.sources.length < 1 || task.sources.length > 8 ||
			!task.sources.every(sourcePath) || !Array.isArray(task.expected) || task.expected.length < 1 || task.expected.length > 8) return undefined;
		const fingerprint = taskFingerprint(task.message);
		if (ids.has(task.id) || fingerprints.has(fingerprint)) return undefined;
		ids.add(task.id);
		fingerprints.add(fingerprint);
		const sources = [...new Set(task.sources)];
		const expected: ExpectedFact[] = [];
		for (const rawFact of task.expected as unknown[]) {
			const fact = objectOf(rawFact);
			if (fact === undefined || !boundedText(fact.answerText, 200) || !boundedText(fact.sourceText, 240) || !sourcePath(fact.path) ||
				!sources.includes(fact.path) || typeof fact.line !== "number" || !Number.isSafeInteger(fact.line) || fact.line < 1) return undefined;
			if (expected.some((item) => item.answerText === fact.answerText && item.path === fact.path && item.line === fact.line)) return undefined;
			expected.push({ answerText: fact.answerText, path: fact.path, line: fact.line, sourceText: fact.sourceText });
		}
		tasks.push({ id: task.id, message: task.message, sources, expected });
	}
	return { taskKind, projectId: record.projectId, revision: record.revision, provider: record.provider, model: record.model,
		repetitions, tasks };
}

export function projectIdOf(value: unknown): value is string {
	return boundedText(value, 512) && value === value.trim() && !/[\u0000-\u001f]/.test(value);
}

export async function runContextExperiment(
	input: ExperimentInput, repository: ToolRouter, memory: LongTermMemory, run: EvaluationRuntime,
	preferences: JavaResearchPreferences, current: MemoryRanking | undefined, candidate: MemoryRanking,
	memoryOptions: Pick<MemoryRetrievalOptions, "limit" | "maxTokens"> = { maxTokens: DEFAULT_MEMORY_TOKEN_BUDGET },
): Promise<{ kind: "evaluated"; experiment: ContextExperiment; passed: boolean } | { kind: "invalid_evidence" } | { kind: "source_unavailable" }> {
	let files: JavaSource[];
	try {
		files = await repository.filesAtRevision(input.revision, [...new Set(input.tasks.flatMap(({ sources }) => sources))]);
	} catch {
		return { kind: "source_unavailable" };
	}
	const byPath = new Map(files.map(({ path, content }) => [path, content]));
	const prepared = [];
	for (const task of input.tasks) {
		const sources = task.sources.map((path) => ({ path, content: byPath.get(path)! }));
		const lines = new Map(sources.map(({ path, content }) => [path, content.split(/\r?\n/)]));
		if (task.expected.some(({ path, line, sourceText }) => !lines.get(path)?.[line - 1]?.includes(sourceText))) {
			return { kind: "invalid_evidence" };
		}
		const context = contextFor("java-research", preferences, current);
		const select = (ranking?: MemoryRanking) => memory.retrieve("java-research", input.projectId, task.message,
			{ ...memoryOptions, ranking })
			.map(({ entry }) => entry);
		prepared.push({
			task,
			message: `${task.message}\n\n${REPLY_FORMAT}\n\n附带的 Java 源码（文件路径和正文）\n${JSON.stringify(sources)}`,
			contexts: {
				baseline: context ?? "",
				memory: withMemories(context, select(current)) ?? "",
				candidate: withMemories(contextFor("java-research", preferences, candidate), select(candidate)) ?? "",
			},
		});
	}
	const experiment: ContextExperiment = {
		id: randomUUID(), revision: input.revision, provider: input.provider, model: input.model, toolBudget: 0,
		repetitions: input.repetitions, tasks: [],
	};
	let improved = false;
	let noRegression = true;
	for (const [index, { task, message, contexts }] of prepared.entries()) {
		const repetitions = [];
		for (let repetition = 1; repetition <= input.repetitions; repetition++) {
			const results = new Map<Group, TaskResult>();
			for (let offset = 0; offset < ARM_ORDER.length; offset++) {
				const group = ARM_ORDER[(index + repetition - 1 + offset) % ARM_ORDER.length]!;
				const usage: ModelUsage[] = [];
				const started = performance.now();
				const reply = await run({ provider: input.provider, model: input.model }, message, contexts[group], (sample) => usage.push(sample));
				results.set(group, {
					group, ...grade(reply, task.expected), elapsedMs: Math.round(performance.now() - started),
					tokens: usage.length === 0 ? null : usage.reduce((sum, sample) => sum + sample.tokens, 0),
					costUsd: usage.length === 0 || usage.some(({ costUsd }) => costUsd === null)
						? null : usage.reduce((sum, sample) => sum + (sample.costUsd ?? 0), 0),
				});
			}
			const before = results.get("memory")!;
			const after = results.get("candidate")!;
			noRegression &&= after.factHits >= before.factHits && after.evidenceHits >= before.evidenceHits &&
				after.extraCitations <= before.extraCitations && (!before.success || after.success);
			improved ||= after.evidenceHits > before.evidenceHits || after.factHits > before.factHits ||
				after.extraCitations < before.extraCitations;
			repetitions.push({ repetition, results: ARM_ORDER.map((group) => results.get(group)!) });
		}
		experiment.tasks.push({ id: task.id, repetitions });
	}
	return { kind: "evaluated", experiment, passed: noRegression && improved };
}

export function grade(reply: string, expected: ExpectedFact[]): Omit<TaskResult, "group" | "elapsedMs" | "tokens" | "costUsd"> {
	const lines = reply.toLowerCase().split(/\r?\n/);
	const citations = new Set<string>();
	for (const match of reply.matchAll(/\[([^\]\r\n]+:[1-9]\d*)\]/g)) citations.add(match[1]);
	const expectedCitations = new Set(expected.map(({ path, line }) => `${path}:${line}`));
	let factHits = 0;
	let evidenceHits = 0;
	for (const { answerText, path, line } of expected) {
		const found = lines.filter((text) => text.includes(answerText.toLowerCase()));
		if (found.length > 0) factHits++;
		if (found.some((text) => text.includes(`[${path.toLowerCase()}:${line}]`))) evidenceHits++;
	}
	const extraCitations = [...citations].filter((citation) => !expectedCitations.has(citation)).length;
	return { expected: expected.length, factHits, evidenceHits, extraCitations,
		success: evidenceHits === expected.length && extraCitations === 0 };
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function boundedText(value: unknown, max: number): value is string {
	return typeof value === "string" && value.trim() !== "" && value.length <= max;
}

function modelIdentifier(value: unknown): value is string {
	return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value);
}
