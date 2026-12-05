// Defines compact structured run state passed between long-horizon agent phases.

export type ContextSummaryStep = {
	taskId: string;
	role: string;
	status: string;
	outcome: string;
	objective?: string;
	verified: boolean;
	summary?: string;
	evidenceReferences: string[];
};

export type ContextSummary = {
	taskGoal: string;
	phase: string;
	completedSteps: ContextSummaryStep[];
	verifiedFindings: string[];
	evidenceReferences: string[];
	unresolvedIssues: string[];
	nextActions: string[];
	importantConstraints: string[];
	currentTask?: { taskId: string; objective: string };
	dependencies?: ContextSummaryStep[];
	planning?: { cause: string; executed: string[]; remainingBudget: number };
	workspaceRevision?: string;
	taskRevision?: number;
};

/** Deduplicates summary references while preserving their original order. */
export function createContextSummary(summary: ContextSummary): ContextSummary {
	return {
		...summary,
		completedSteps: summarizeSteps(summary.completedSteps),
		...(summary.dependencies === undefined ? {} : { dependencies: summarizeSteps(summary.dependencies) }),
		verifiedFindings: unique(summary.verifiedFindings),
		evidenceReferences: unique(summary.evidenceReferences),
		unresolvedIssues: unique(summary.unresolvedIssues),
		nextActions: unique(summary.nextActions),
		importantConstraints: unique(summary.importantConstraints),
		...(summary.planning === undefined ? {} : { planning: { ...summary.planning, executed: unique(summary.planning.executed) } }),
	};
}

function summarizeSteps(steps: ContextSummaryStep[]): ContextSummaryStep[] {
	return steps.map((step) => ({ ...step, evidenceReferences: unique(step.evidenceReferences) }));
}

function unique(values: string[]): string[] {
	return [...new Set(values)];
}
