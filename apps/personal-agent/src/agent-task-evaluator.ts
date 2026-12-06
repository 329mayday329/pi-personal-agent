// Scores task answers against facts, required elements, and a pinned source snapshot.

import type { TaskKind } from "./context-engine.ts";

type NonEmpty<T> = readonly [T, ...T[]];

export type TaskEvidence = { path: string; line: number; sourceText: string };
export type TaskFact = { id: string; acceptedPhrases: NonEmpty<string>; evidence: NonEmpty<TaskEvidence> };
export type TaskRequirement = { id: string; acceptedPhrases: NonEmpty<string> };
export type TaskCategory =
	| "single-file-analysis"
	| "cross-module-call-chain"
	| "architecture-analysis"
	| "multi-step-debugging"
	| "cross-session-memory"
	| "long-horizon-recovery";
export type TaskDifficulty = "basic" | "intermediate" | "advanced";
export type BenchmarkSplit = "train" | "validation" | "test";

export type AgentTaskBenchmarkCase = {
	id: string;
	projectId: string;
	taskKind: TaskKind;
	category: TaskCategory;
	difficulty: TaskDifficulty;
	split: BenchmarkSplit;
	revision: string;
	prompt: string;
	constraints: readonly string[];
	expectedFacts: NonEmpty<TaskFact>;
	requiredElements: NonEmpty<TaskRequirement>;
	/** Minimum weighted score from 0 to 100 required for task success. */
	successThreshold: number;
};

export type AgentTaskBenchmarkSuite = {
	id: string;
	version: string;
	origin: "simulated" | "repository_snapshot";
	description: string;
	cases: readonly AgentTaskBenchmarkCase[];
};

export type PinnedSourceSnapshot = { revision: string; files: ReadonlyMap<string, string> };
/** Human rubric scores use the same 0 to 100 scale as the automatic metrics. */
export type HumanTaskScores = { reasoningQuality: number; instructionFollowing: number };

export type TaskEvaluationMetrics = {
	factAccuracy: number;
	evidenceAccuracy: number;
	evidenceCoverage: number;
	citationPrecision: number;
	taskCoverage: number;
	objectiveScore: number;
	objectiveSuccess: boolean;
	reasoningQuality: number | null;
	instructionFollowing: number | null;
	totalScore: number | null;
	taskSuccess: boolean | null;
	factsExpected: number;
	factsMatched: number;
	factsWithEvidence: number;
	requirementsExpected: number;
	requirementsCovered: number;
	citations: { total: number; supported: number; unsupported: number; fabricated: number };
};

export type TaskEvaluation =
	| { kind: "invalid_benchmark"; reason: "revision_mismatch" | "source_snapshot_missing" | "expected_evidence_missing" }
	| { kind: "not_run" }
	| { kind: "awaiting_review"; metrics: TaskEvaluationMetrics }
	| { kind: "complete"; metrics: TaskEvaluationMetrics };

type Citation = { path: string; line: number; answerLine: number };

const SCORE_WEIGHTS = { factAccuracy: 35, evidenceAccuracy: 25, taskCoverage: 20, reasoningQuality: 10, instructionFollowing: 10 } as const;
const OBJECTIVE_SCORE_WEIGHT = SCORE_WEIGHTS.factAccuracy + SCORE_WEIGHTS.evidenceAccuracy + SCORE_WEIGHTS.taskCoverage;
const CITATION = /\[([^\]\r\n]+):(\d+)\]/g;

/** Scores a final answer against a benchmark case and its exact repository revision. */
export function evaluateAgentTask(
	benchmark: AgentTaskBenchmarkCase,
	answer: string,
	snapshot: PinnedSourceSnapshot,
	humanScores?: HumanTaskScores,
): TaskEvaluation {
	if (snapshot.revision !== benchmark.revision) return { kind: "invalid_benchmark", reason: "revision_mismatch" };
	const sourceLines = new Map([...snapshot.files].map(([path, source]) => [path, source.split(/\r?\n/)]));
	for (const fact of benchmark.expectedFacts) {
		for (const evidence of fact.evidence) {
			const source = sourceLines.get(evidence.path)?.[evidence.line - 1];
			if (source === undefined || !source.includes(evidence.sourceText)) {
				return { kind: "invalid_benchmark", reason: "expected_evidence_missing" };
			}
		}
	}

	const answerLines = answer.split(/\r?\n/);
	const citations = citationsOf(answerLines);
	const citationLocations = new Map<number, Map<string, Set<number>>>();
	for (const citation of citations) addLocation(citationLocations, citation.answerLine, citation.path, citation.line);
	const supportedLocations = new Map<number, Map<string, Set<number>>>();
	let factsMatched = 0;
	let factsWithEvidence = 0;
	for (const fact of benchmark.expectedFacts) {
		const matchingAnswerLines = answerLines.flatMap((line, index) =>
			fact.acceptedPhrases.some((phrase) => containsPhrase(line, phrase)) ? [index] : []);
		if (matchingAnswerLines.length === 0) continue;
		factsMatched++;
		if (fact.evidence.some(({ path, line }) => matchingAnswerLines.some((answerLine) =>
			hasLocation(citationLocations, answerLine, path, line)))) factsWithEvidence++;
		for (const answerLine of matchingAnswerLines) {
			for (const evidence of fact.evidence) addLocation(supportedLocations, answerLine, evidence.path, evidence.line);
		}
	}
	const requirementsCovered = benchmark.requiredElements.filter(({ acceptedPhrases }) =>
		acceptedPhrases.some((phrase) => containsPhrase(answer, phrase))).length;
	let supportedCitations = 0;
	let unsupportedCitations = 0;
	let fabricatedCitations = 0;
	for (const { path, line, answerLine } of citations) {
		if (!Number.isSafeInteger(line) || sourceLines.get(path)?.[line - 1] === undefined) fabricatedCitations++;
		else if (hasLocation(supportedLocations, answerLine, path, line)) supportedCitations++;
		else unsupportedCitations++;
	}
	const totalCitations = citations.length;
	const factAccuracy = percentage(factsMatched, benchmark.expectedFacts.length);
	const evidenceCoverage = percentage(factsWithEvidence, benchmark.expectedFacts.length);
	const citationPrecision = totalCitations === 0 ? 0 : percentage(supportedCitations, totalCitations);
	const evidenceAccuracy = rounded((evidenceCoverage + citationPrecision) / 2);
	const taskCoverage = percentage(requirementsCovered, benchmark.requiredElements.length);
	const objectiveScore = rounded(
		(SCORE_WEIGHTS.factAccuracy * factAccuracy + SCORE_WEIGHTS.evidenceAccuracy * evidenceAccuracy +
			SCORE_WEIGHTS.taskCoverage * taskCoverage) / OBJECTIVE_SCORE_WEIGHT,
	);
	const objectiveSuccess = objectiveScore >= benchmark.successThreshold && fabricatedCitations === 0;
	const reasoningQuality = humanScores?.reasoningQuality ?? null;
	const instructionFollowing = humanScores?.instructionFollowing ?? null;
	const hasHumanScores = reasoningQuality !== null && instructionFollowing !== null;
	const totalScore = hasHumanScores ? rounded(
		(SCORE_WEIGHTS.factAccuracy * factAccuracy + SCORE_WEIGHTS.evidenceAccuracy * evidenceAccuracy +
			SCORE_WEIGHTS.taskCoverage * taskCoverage + SCORE_WEIGHTS.reasoningQuality * reasoningQuality +
			SCORE_WEIGHTS.instructionFollowing * instructionFollowing) / 100,
	) : null;
	const metrics: TaskEvaluationMetrics = {
		factAccuracy, evidenceAccuracy, evidenceCoverage, citationPrecision, taskCoverage, objectiveScore, objectiveSuccess,
		reasoningQuality, instructionFollowing, totalScore,
		taskSuccess: totalScore === null ? null : totalScore >= benchmark.successThreshold && fabricatedCitations === 0,
		factsExpected: benchmark.expectedFacts.length, factsMatched, factsWithEvidence,
		requirementsExpected: benchmark.requiredElements.length, requirementsCovered,
		citations: { total: totalCitations, supported: supportedCitations, unsupported: unsupportedCitations, fabricated: fabricatedCitations },
	};
	return hasHumanScores ? { kind: "complete", metrics } : { kind: "awaiting_review", metrics };
}

function citationsOf(answerLines: readonly string[]): Citation[] {
	const citations: Citation[] = [];
	for (const [answerLine, text] of answerLines.entries()) {
		for (const match of text.matchAll(CITATION)) citations.push({ path: match[1]!, line: Number(match[2]), answerLine });
	}
	return citations;
}

function addLocation(locations: Map<number, Map<string, Set<number>>>, answerLine: number, path: string, line: number): void {
	let paths = locations.get(answerLine);
	if (paths === undefined) {
		paths = new Map<string, Set<number>>();
		locations.set(answerLine, paths);
	}
	let lines = paths.get(path);
	if (lines === undefined) {
		lines = new Set<number>();
		paths.set(path, lines);
	}
	lines.add(line);
}

function hasLocation(
	locations: ReadonlyMap<number, ReadonlyMap<string, ReadonlySet<number>>>,
	answerLine: number,
	path: string,
	line: number,
): boolean {
	return locations.get(answerLine)?.get(path)?.has(line) ?? false;
}

function containsPhrase(text: string, phrase: string): boolean {
	return normalize(text).includes(normalize(phrase));
}

function normalize(text: string): string {
	return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function percentage(part: number, whole: number): number {
	return rounded((part / whole) * 100);
}

function rounded(score: number): number {
	return Number(score.toFixed(1));
}
