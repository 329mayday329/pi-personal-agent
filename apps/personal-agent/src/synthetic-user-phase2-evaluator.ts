// Computes descriptive metrics for fake-runtime component and workflow observations.

export type BenchmarkRate = { numerator: number; denominator: number; value: number | null };

/** Returns a rate without inventing a score when the benchmark has no eligible cases. */
export function benchmarkRate(numerator: number, denominator: number): BenchmarkRate {
	return { numerator, denominator, value: denominator === 0 ? null : numerator / denominator };
}

/** Scores retrieved memory references against expected IDs at the requested cutoff. */
export function retrievalMetrics(
	selectedIds: readonly string[], expectedIds: readonly string[], cutoff: number,
): { precisionAtK: BenchmarkRate; recallAtK: BenchmarkRate; reciprocalRank: number } {
	const selected = selectedIds.slice(0, cutoff);
	const hits = selected.filter((id) => expectedIds.includes(id));
	const firstRank = selected.findIndex((id) => expectedIds.includes(id));
	return {
		precisionAtK: benchmarkRate(hits.length, cutoff),
		recallAtK: benchmarkRate(hits.length, expectedIds.length),
		reciprocalRank: firstRank === -1 ? 0 : 1 / (firstRank + 1),
	};
}

/** Calculates strict accepted-phrase coverage for deterministic fixture responses. */
export function phraseCoverage(reply: string, criteria: readonly { acceptedPhrases: readonly string[] }[]): BenchmarkRate {
	const matched = criteria.filter(({ acceptedPhrases }) => acceptedPhrases.some((phrase) => reply.includes(phrase))).length;
	return benchmarkRate(matched, criteria.length);
}
