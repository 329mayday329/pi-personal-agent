// Aggregates per-task evaluations without allowing quality metrics to hide invalid evidence.

import type { TaskEvaluation, TaskEvaluationMetrics } from "./agent-task-evaluator.ts";

export type AgentTaskEvaluationRecord = { caseId: string; evaluation: TaskEvaluation };
export type AgentTaskEvaluationMetadata = {
	suiteId: string;
	suiteVersion: string;
	runId: string;
	projectId: string;
	revision: string;
	provider: string;
	model: string;
	profileVersion: string | null;
};

export type AgentTaskEvaluationReport = {
	metadata: AgentTaskEvaluationMetadata;
	results: readonly AgentTaskEvaluationRecord[];
	summary: {
		cases: number;
		validCases: number;
		invalidBenchmarks: number;
		awaitingReview: number;
	reviewedCases: number;
		taskSuccessRate: number | null;
		meanTaskScore: number | null;
		factAccuracy: number | null;
		evidenceAccuracy: number | null;
		taskCoverage: number | null;
		citations: { total: number; supported: number; unsupported: number; fabricated: number };
	};
};

/** Builds a reproducible summary while keeping benchmark integrity failures visible. */
export function buildAgentTaskEvaluationReport(
	metadata: AgentTaskEvaluationMetadata,
	results: readonly AgentTaskEvaluationRecord[],
): AgentTaskEvaluationReport {
	const validMetrics: TaskEvaluationMetrics[] = [];
	let invalidBenchmarks = 0;
	let awaitingReview = 0;
	let reviewedCases = 0;
	let successfulCases = 0;
	let scoreTotal = 0;
	let citationsTotal = 0;
	let supportedCitations = 0;
	let unsupportedCitations = 0;
	let fabricatedCitations = 0;
	for (const { evaluation } of results) {
		if (evaluation.kind === "invalid_benchmark") {
			invalidBenchmarks++;
			continue;
		}
		const { metrics } = evaluation;
		validMetrics.push(metrics);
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
		metadata,
		results,
		summary: {
			cases: results.length,
			validCases: validMetrics.length,
			invalidBenchmarks,
			awaitingReview,
			reviewedCases,
			taskSuccessRate: reviewedCases === 0 ? null : rounded((successfulCases / reviewedCases) * 100),
			meanTaskScore: reviewedCases === 0 ? null : rounded(scoreTotal / reviewedCases),
			factAccuracy: mean(validMetrics.map(({ factAccuracy }) => factAccuracy)),
			evidenceAccuracy: mean(validMetrics.map(({ evidenceAccuracy }) => evidenceAccuracy)),
			taskCoverage: mean(validMetrics.map(({ taskCoverage }) => taskCoverage)),
			citations: {
				total: citationsTotal,
				supported: supportedCitations,
				unsupported: unsupportedCitations,
				fabricated: fabricatedCitations,
			},
		},
	};
}

function mean(values: readonly number[]): number | null {
	if (values.length === 0) return null;
	return rounded(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function rounded(value: number): number {
	return Number(value.toFixed(1));
}
