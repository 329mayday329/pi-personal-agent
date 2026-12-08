// Scores textual pseudo-tool claims separately from structured tool executions.

export type ToolHallucination = {
	tool_hallucination: boolean;
	unexecutedActionClaimCount: number;
	claimedToolNames: readonly string[];
};

export type BenchmarkToolTelemetry = {
	registeredExtensionNames: readonly string[];
	registeredToolDefinitions: readonly string[];
	registeredToolDefinitionCount: number;
	modelVisibleToolNames: readonly string[];
	modelVisibleToolCount: number;
	toolExecutionCount: number;
	structuredToolCallCount: number;
	invalidStructuredCallCount: number;
	successfulToolExecutionCount: number;
};

export type ToolProtocolSummary = {
	modelCallCount: number;
	instrumentedModelCallCount: number;
	toolHallucinationReplyCount: number;
	toolHallucinationRate: number | null;
	unexecutedActionClaimCount: number;
	structuredToolCallCount: number;
	invalidStructuredCallCount: number;
	invalidStructuredCallRate: number | null;
	toolExecutionCount: number;
	successfulToolExecutionCount: number;
	toolExecutionSuccessRate: number | null;
	modelVisibleToolCountTotal: number;
	modelVisibleToolCountMean: number | null;
	modelVisibleToolCountMax: number | null;
	pureNoToolModeProven: boolean;
};

const PSEUDO_TOOL_TAG = /<\s*(tool_call|tool_use|tool_code|personal_memory_read)\b/giu;

/** Counts pseudo-tool tags as unexecuted text without parsing or executing their contents. */
export function detectToolHallucination(reply: string): ToolHallucination {
	const claimedToolNames = [...reply.matchAll(PSEUDO_TOOL_TAG)].map((match) => match[1]!.toLowerCase());
	return {
		tool_hallucination: claimedToolNames.length > 0,
		unexecutedActionClaimCount: claimedToolNames.length,
		claimedToolNames,
	};
}

/** Aggregates textual claims and real runtime telemetry without treating them as the same event. */
export function summarizeToolProtocol(
	modelCalls: readonly { rawOutput: string; toolTelemetry?: BenchmarkToolTelemetry }[],
): ToolProtocolSummary {
	const telemetry = modelCalls.flatMap(({ toolTelemetry }) => toolTelemetry === undefined ? [] : [toolTelemetry]);
	const hallucinations = modelCalls.map(({ rawOutput }) => detectToolHallucination(rawOutput));
	const toolCounts = telemetry.map(({ modelVisibleToolCount }) => modelVisibleToolCount);
	const hallucinationReplies = hallucinations.filter(({ tool_hallucination }) => tool_hallucination).length;
	const structuredToolCallCount = telemetry.reduce((sum, event) => sum + event.structuredToolCallCount, 0);
	const invalidStructuredCallCount = telemetry.reduce((sum, event) => sum + event.invalidStructuredCallCount, 0);
	const toolExecutionCount = telemetry.reduce((sum, event) => sum + event.toolExecutionCount, 0);
	const successfulToolExecutionCount = telemetry.reduce((sum, event) => sum + event.successfulToolExecutionCount, 0);
	return {
		modelCallCount: modelCalls.length,
		instrumentedModelCallCount: telemetry.length,
		toolHallucinationReplyCount: hallucinationReplies,
		toolHallucinationRate: modelCalls.length === 0 ? null : hallucinationReplies / modelCalls.length,
		unexecutedActionClaimCount: hallucinations.reduce((sum, { unexecutedActionClaimCount }) => sum + unexecutedActionClaimCount, 0),
		structuredToolCallCount,
		invalidStructuredCallCount,
		invalidStructuredCallRate: structuredToolCallCount === 0 ? null : invalidStructuredCallCount / structuredToolCallCount,
		toolExecutionCount,
		successfulToolExecutionCount,
		toolExecutionSuccessRate: toolExecutionCount === 0 ? null : successfulToolExecutionCount / toolExecutionCount,
		modelVisibleToolCountTotal: toolCounts.reduce((sum, count) => sum + count, 0),
		modelVisibleToolCountMean: toolCounts.length === 0 ? null : toolCounts.reduce((sum, count) => sum + count, 0) / toolCounts.length,
		modelVisibleToolCountMax: toolCounts.length === 0 ? null : Math.max(...toolCounts),
		pureNoToolModeProven: modelCalls.length > 0 && telemetry.length === modelCalls.length && toolCounts.every((count) => count === 0) &&
			telemetry.every(({ toolExecutionCount: executions }) => executions === 0),
	};
}
