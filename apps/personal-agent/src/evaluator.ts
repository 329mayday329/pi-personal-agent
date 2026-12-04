// Scores a candidate's preference predictions against labels held out from training.

import type { JavaResearchPreferences } from "./harness-profile.ts";
import type { ContextExperiment } from "./java-context-experiment.ts";
import type { PolicyExperiment } from "./policy-evolution.ts";
import type { ResearchFeedback } from "./trajectory-store.ts";

export const RESEARCH_KEYS = ["architectureFirst", "traceCalls", "conciseCode", "interviewSummary"] as const;
type ResearchKey = (typeof RESEARCH_KEYS)[number];

export type Evaluation = {
	passed: boolean;
	contextExperiment?: ContextExperiment;
	policyExperiment?: PolicyExperiment;
	scores: { key: ResearchKey; observations: number; baseline: number; candidate: number }[];
};

export function evaluatePreferences(
	baseline: JavaResearchPreferences,
	candidate: JavaResearchPreferences,
	heldOut: readonly ResearchFeedback[],
): Evaluation {
	const scores: Evaluation["scores"] = [];
	for (const key of RESEARCH_KEYS) {
		if (baseline[key] === candidate[key]) continue;
		const labels = heldOut.flatMap((feedback) => (feedback[key] === undefined ? [] : [feedback[key]]));
		scores.push({
			key,
			observations: labels.length,
			baseline: labels.filter((want) => want === baseline[key]).length,
			candidate: labels.filter((want) => want === candidate[key]).length,
		});
	}
	return {
		passed:
			scores.length > 0 &&
			scores.every((score) =>
				score.observations >= 3 && score.candidate > score.baseline && score.candidate / score.observations >= 0.7,
			),
		scores,
	};
}
