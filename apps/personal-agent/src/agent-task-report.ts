// Aggregates task metrics overall and by project, category, and difficulty.

import type {
	AgentTaskBenchmarkCase,
	BenchmarkSplit,
	TaskEvaluation,
	TaskEvaluationMetrics,
} from "./agent-task-evaluator.ts";

export type AgentTaskEvaluationRecord = {
	caseId: string;
	projectId: string;
	revision: string;
	category: AgentTaskBenchmarkCase["category"];
	difficulty: AgentTaskBenchmarkCase["difficulty"];
	split: AgentTaskBenchmarkCase["split"];
	evaluation: TaskEvaluation;
};
export type AgentTaskEvaluationMetadata = {
	suiteId: string;
	suiteVersion: string;
	suiteOrigin: "simulated" | "repository_snapshot";
	split: BenchmarkSplit;
	runId: string;
	provider: string;
	model: string;
	profileVersion: string | null;
};
export type AgentTaskEvaluationGroupSummary = {
	cases: number;
	validCases: number;
	invalidBenchmarks: number;
	notRun: number;
	awaitingReview: number;
	reviewedCases: number;
	objectiveSuccessRate: number | null;
	meanObjectiveScore: number | null;
	taskSuccessRate: number | null;
	meanTaskScore: number | null;
	factAccuracy: number | null;
	evidenceAccuracy: number | null;
	evidenceCoverage: number | null;
	citationPrecision: number | null;
	taskCoverage: number | null;
	citations: { total: number; supported: number; unsupported: number; fabricated: number };
};
export type AgentTaskEvaluationSummary = AgentTaskEvaluationGroupSummary & {
	byProject: Record<string, AgentTaskEvaluationGroupSummary>;
	byCategory: Record<string, AgentTaskEvaluationGroupSummary>;
	byDifficulty: Record<string, AgentTaskEvaluationGroupSummary>;
};
export type AgentTaskEvaluationReport = {
	metadata: AgentTaskEvaluationMetadata;
	results: readonly AgentTaskEvaluationRecord[];
	summary: AgentTaskEvaluationSummary;
};

/** Builds overall and stratified metrics without allowing averages to hide invalid evidence. */
export function buildAgentTaskEvaluationReport(
	metadata: AgentTaskEvaluationMetadata,
	results: readonly AgentTaskEvaluationRecord[],
): AgentTaskEvaluationReport {
	return {
		metadata,
		results,
		summary: {
			...summarize(results),
			byProject: breakdown(results, ({ projectId }) => projectId),
			byCategory: breakdown(results, ({ category }) => category),
			byDifficulty: breakdown(results, ({ difficulty }) => difficulty),
		},
	};
}

function summarize(results: readonly AgentTaskEvaluationRecord[]): AgentTaskEvaluationGroupSummary {
	const validMetrics: TaskEvaluationMetrics[] = [];
	let invalidBenchmarks = 0;
	let notRun = 0;
	let awaitingReview = 0;
	let reviewedCases = 0;
	let successfulCases = 0;
	let objectiveSuccessfulCases = 0;
	let objectiveScoreTotal = 0;
	let scoreTotal = 0;
	let citationsTotal = 0;
	let supportedCitations = 0;
	let unsupportedCitations = 0;
	let fabricatedCitations = 0;
	for (const { evaluation } of results) {
		if (evaluation.kind === "not_run") {
			notRun++;
			continue;
		}
		if (evaluation.kind === "invalid_benchmark") {
			invalidBenchmarks++;
			continue;
		}
		const { metrics } = evaluation;
		validMetrics.push(metrics);
		if (metrics.objectiveSuccess) objectiveSuccessfulCases++;
		objectiveScoreTotal += metrics.objectiveScore;
		citationsTotal += metrics.citations.total;
		supportedCitations += metrics.citations.supported;
		unsupportedCitations += metrics.citations.unsupported;
		fabricatedCitations += metrics.citations.fabricated;
		if (evaluation.kind === "awaiting_review") {
			awaitingReview++;
			continue;
		}
		if (metrics.taskSuccess === null || metrics.totalScore === null) continue;
		reviewedCases++;
		if (metrics.taskSuccess) successfulCases++;
		scoreTotal += metrics.totalScore;
	}
	return {
		cases: results.length,
		validCases: validMetrics.length,
		invalidBenchmarks,
		notRun,
		awaitingReview,
		reviewedCases,
		objectiveSuccessRate: validMetrics.length === 0 ? null : rounded((objectiveSuccessfulCases / validMetrics.length) * 100),
		meanObjectiveScore: mean(validMetrics.map(({ objectiveScore }) => objectiveScore)),
		taskSuccessRate: reviewedCases === 0 ? null : rounded((successfulCases / reviewedCases) * 100),
		meanTaskScore: reviewedCases === 0 ? null : rounded(scoreTotal / reviewedCases),
		factAccuracy: mean(validMetrics.map(({ factAccuracy }) => factAccuracy)),
		evidenceAccuracy: mean(validMetrics.map(({ evidenceAccuracy }) => evidenceAccuracy)),
		evidenceCoverage: mean(validMetrics.map(({ evidenceCoverage }) => evidenceCoverage)),
		citationPrecision: mean(validMetrics.map(({ citationPrecision }) => citationPrecision)),
		taskCoverage: mean(validMetrics.map(({ taskCoverage }) => taskCoverage)),
		citations: {
			total: citationsTotal,
			supported: supportedCitations,
			unsupported: unsupportedCitations,
			fabricated: fabricatedCitations,
		},
	};
}

function breakdown(
	results: readonly AgentTaskEvaluationRecord[],
	keyOf: (record: AgentTaskEvaluationRecord) => string,
): Record<string, AgentTaskEvaluationGroupSummary> {
	const groups = new Map<string, AgentTaskEvaluationRecord[]>();
	for (const result of results) {
		const key = keyOf(result);
		const group = groups.get(key);
		if (group === undefined) groups.set(key, [result]);
		else group.push(result);
	}
	const summaries: Record<string, AgentTaskEvaluationGroupSummary> = {};
	for (const [key, group] of groups) summaries[key] = summarize(group);
	return summaries;
}

function mean(values: readonly number[]): number | null {
	if (values.length === 0) return null;
	return rounded(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function rounded(value: number): number {
	return Number(value.toFixed(1));
}
