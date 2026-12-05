// Builds a compact, content-free summary of one completed agent run.

import type { TaskKind } from "./context-engine.ts";
import type { RetrievalTrace, TaskRun } from "./run-trace.ts";

export type MemoryRolloutSummary = {
	taskKind: TaskKind;
	outcome: string;
	elapsedMs: number;
	profileVersions: number[];
	retrieval: Pick<RetrievalTrace, "level" | "reason" | "scope" | "disposition" | "selectedCount"> | null;
	tools: { name: string; outcome: "completed" | "failed" | "pending" }[];
	planning: {
		plans: { revision: number; cause: string; taskCount: number }[];
		delegatedTaskCount: number;
		findings: { verified: number; blocked: number; unverified: number };
		qualityOutcomes: ("accepted" | "revise" | "partial")[];
	};
};

/** Summarizes execution metadata without copying prompts, source text, tool arguments, or outputs. */
export function memoryRolloutSummaryOf(
	taskKind: TaskKind,
	outcome: string,
	elapsedMs: number,
	profileVersions: number[],
	run: TaskRun,
): MemoryRolloutSummary {
	const context = run.steps.find((step) => step.kind === "context");
	const retrieval = context?.kind === "context" && context.retrieval !== undefined
		? {
			level: context.retrieval.level,
			reason: context.retrieval.reason,
			scope: context.retrieval.scope,
			disposition: context.retrieval.disposition,
			selectedCount: context.retrieval.selectedCount,
		}
		: null;
	const tools: MemoryRolloutSummary["tools"] = [];
	const plans: MemoryRolloutSummary["planning"]["plans"] = [];
	const findings = { verified: 0, blocked: 0, unverified: 0 };
	const qualityOutcomes: MemoryRolloutSummary["planning"]["qualityOutcomes"] = [];
	let delegatedTaskCount = 0;
	for (const step of run.steps) {
		switch (step.kind) {
			case "tool":
				tools.push({
					name: step.action.name,
					outcome: step.observation.kind === "failed" ? "failed" :
						step.observation.kind === "pending" ? "pending" : "completed",
				});
				break;
			case "plan":
				plans.push({ revision: step.revision, cause: step.cause, taskCount: step.tasks.length });
				break;
			case "delegate":
				delegatedTaskCount++;
				break;
			case "finding":
				findings[step.outcome]++;
				break;
			case "quality":
				qualityOutcomes.push(step.outcome);
				break;
		}
	}
	return {
		taskKind, outcome, elapsedMs, profileVersions, retrieval, tools,
		planning: { plans, delegatedTaskCount, findings, qualityOutcomes },
	};
}
