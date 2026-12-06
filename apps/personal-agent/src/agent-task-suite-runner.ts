// Evaluates answer artifacts against versioned task suites and pinned project snapshots.

import type {
	AgentTaskBenchmarkSuite,
	BenchmarkSplit,
	HumanTaskScores,
	PinnedSourceSnapshot,
} from "./agent-task-evaluator.ts";
import { evaluateAgentTask } from "./agent-task-evaluator.ts";
import {
	buildAgentTaskEvaluationReport,
	type AgentTaskEvaluationReport,
} from "./agent-task-report.ts";

export type AgentTaskAnswer = { caseId: string; answer: string; humanScores?: HumanTaskScores };
export type AgentTaskAnswerArtifact = {
	suiteId: string;
	suiteVersion: string;
	split: BenchmarkSplit;
	runId: string;
	provider: string;
	model: string;
	profileVersion: string | null;
	answers: readonly AgentTaskAnswer[];
};

export type AgentTaskAnswerArtifactParse =
	| { kind: "valid"; artifact: AgentTaskAnswerArtifact }
	| {
		kind: "invalid";
		reason:
			| "object_required"
			| "suite_mismatch"
			| "metadata_invalid"
			| "answers_invalid"
			| "unknown_case"
			| "duplicate_case"
			| "human_scores_invalid";
	};

export type AgentTaskPinnedProjectSnapshot = {
	projectId: string;
	snapshot: PinnedSourceSnapshot;
};

/** Parses an answer artifact from the CLI boundary and checks its task IDs against the suite. */
export function parseAgentTaskAnswerArtifact(
	value: unknown,
	suite: AgentTaskBenchmarkSuite,
): AgentTaskAnswerArtifactParse {
	const record = recordOf(value);
	if (record === undefined) return { kind: "invalid", reason: "object_required" };
	if (record.suiteId !== suite.id || record.suiteVersion !== suite.version) {
		return { kind: "invalid", reason: "suite_mismatch" };
	}
	if (record.split !== "train" && record.split !== "validation" && record.split !== "test") {
		return { kind: "invalid", reason: "metadata_invalid" };
	}
	if (!nonEmptyText(record.runId) || !nonEmptyText(record.provider) || !nonEmptyText(record.model) ||
		!(record.profileVersion === null || nonEmptyText(record.profileVersion))) {
		return { kind: "invalid", reason: "metadata_invalid" };
	}
	if (!Array.isArray(record.answers)) return { kind: "invalid", reason: "answers_invalid" };
	const knownCaseIds = new Set(suite.cases.filter(({ split }) => split === record.split).map(({ id }) => id));
	const seenCaseIds = new Set<string>();
	const answers: AgentTaskAnswer[] = [];
	for (const rawAnswer of record.answers) {
		const answerRecord = recordOf(rawAnswer);
		if (answerRecord === undefined || !nonEmptyText(answerRecord.caseId) ||
			typeof answerRecord.answer !== "string" || answerRecord.answer.length > 100_000) {
			return { kind: "invalid", reason: "answers_invalid" };
		}
		if (!knownCaseIds.has(answerRecord.caseId)) return { kind: "invalid", reason: "unknown_case" };
		if (seenCaseIds.has(answerRecord.caseId)) return { kind: "invalid", reason: "duplicate_case" };
		seenCaseIds.add(answerRecord.caseId);
		const humanScores = humanScoresOf(answerRecord.humanScores);
		if (humanScores.kind === "invalid") return { kind: "invalid", reason: "human_scores_invalid" };
		answers.push({
			caseId: answerRecord.caseId,
			answer: answerRecord.answer,
			...(humanScores.kind === "valid" ? { humanScores: humanScores.scores } : {}),
		});
	}
	return {
		kind: "valid",
		artifact: {
			suiteId: suite.id,
			suiteVersion: suite.version,
			split: record.split,
			runId: record.runId,
			provider: record.provider,
			model: record.model,
			profileVersion: record.profileVersion,
			answers,
		},
	};
}

/** Evaluates submitted answers and records missing outputs as not_run. */
export function evaluateAgentTaskSuite(
	suite: AgentTaskBenchmarkSuite,
	artifact: AgentTaskAnswerArtifact,
	snapshots: readonly AgentTaskPinnedProjectSnapshot[],
): AgentTaskEvaluationReport {
	const answers = new Map(artifact.answers.map((answer) => [answer.caseId, answer]));
	const results = suite.cases.filter(({ split }) => split === artifact.split).map((benchmark) => {
		const answer = answers.get(benchmark.id);
		const snapshot = snapshots.find(({ projectId, snapshot }) =>
			projectId === benchmark.projectId && snapshot.revision === benchmark.revision)?.snapshot;
		const evaluation = snapshot === undefined
			? {
				kind: "invalid_benchmark" as const,
				reason: snapshots.some(({ projectId }) => projectId === benchmark.projectId)
					? "revision_mismatch" as const
					: "source_snapshot_missing" as const,
			}
			: answer === undefined
				? { kind: "not_run" as const }
				: evaluateAgentTask(benchmark, answer.answer, snapshot, answer.humanScores);
		return {
			caseId: benchmark.id,
			projectId: benchmark.projectId,
			revision: benchmark.revision,
			category: benchmark.category,
			difficulty: benchmark.difficulty,
			split: benchmark.split,
			evaluation,
		};
	});
	return buildAgentTaskEvaluationReport({
		suiteId: suite.id,
		suiteVersion: suite.version,
		suiteOrigin: suite.origin,
		split: artifact.split,
		runId: artifact.runId,
		provider: artifact.provider,
		model: artifact.model,
		profileVersion: artifact.profileVersion,
	}, results);
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: undefined;
}

function nonEmptyText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

function humanScoresOf(value: unknown):
	| { kind: "absent" }
	| { kind: "valid"; scores: HumanTaskScores }
	| { kind: "invalid" } {
	if (value === undefined) return { kind: "absent" };
	const record = recordOf(value);
	if (record === undefined || !score(record.reasoningQuality) || !score(record.instructionFollowing)) {
		return { kind: "invalid" };
	}
	return {
		kind: "valid",
		scores: { reasoningQuality: record.reasoningQuality, instructionFollowing: record.instructionFollowing },
	};
}

function score(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}
