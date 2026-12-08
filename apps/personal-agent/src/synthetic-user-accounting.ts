// Accounts for immutable Synthetic User Benchmark artifacts without mixing runs.

export type SyntheticUserArtifactFamily = "legacy-pilot-v1" | "phase2.3-validation-v1";

export type SyntheticUserAccountingStage = {
	stage: "workflow" | "memory_capture" | "claim_support_review";
	source: "run_model_calls" | "top_level_model_calls" | "supplemental_extraction_summary";
	includedInPrimaryUsageTotals: boolean;
	modelCallCount: number;
	providerUsageEventCount: number;
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
};

export type SyntheticUserArtifactAccounting = {
	artifactFamily: SyntheticUserArtifactFamily;
	schemaVersion: "v1";
	sourceFile: string;
	sourceSha256: string;
	counts: {
		scenarioCount: number | null;
		captureTurnCount: number | null;
		ordinaryWorkflowRunCount: number;
		comparisonRunCount: number;
		runRecordCount: number;
		retrievalComparisonSummaryCount: number;
		modelCallRecordCount: number;
		modelCallCount: number;
		providerUsageEventCount: number;
	};
	workflowStatusDistribution: readonly { status: string; count: number }[];
	comparisonStatusDistribution: readonly { status: string; count: number }[];
	modelCallStatusDistribution: readonly { status: string; count: number }[];
	missingUsageCallCount: number;
	failedWorkflowRunCount: number;
	failedComparisonRunCount: number;
	failedModelCallRecordCount: number;
	timeoutWorkflowRunCount: number;
	timeoutComparisonRunCount: number;
	timeoutModelCallRecordCount: number;
	stages: readonly SyntheticUserAccountingStage[];
	tokens: {
		input: number;
		output: number;
		total: number;
		totalMinusInputOutput: number;
	usageBreakdownStatus: "input_output_matches_total" | "usage_breakdown_unresolved";
	};
	cost: { availability: "available" | "partial" | "unavailable"; usd: number | null };
	traceAudit: {
		traceIdCount: number;
		reusedTraceIdGroupCount: number;
		rowsInReusedTraceIdGroups: number;
		excessRowsFromTraceReuse: number;
		stableCallKeyStrategy: "legacy-source-array-location-no-deduplication" | "traceId+stage+startedAt";
		duplicateStableCallKeyCount: number | null;
		nestedWorkflowCallMatchCount: number | null;
	};
	consistency: { status: "passed"; checks: readonly string[] };
	supplementalAggregates: readonly {
		stage: "memory_capture";
		usageEventCount: number;
		inputTokens: number;
		outputTokens: number;
		totalTokens: number;
		includedInPrimaryUsageTotals: false;
	}[];
};

export type SyntheticUserAccountingLedger = {
	ledgerVersion: "1.0.0";
	dataBoundary: "synthetic_user_benchmark_only";
	artifacts: readonly SyntheticUserArtifactAccounting[];
};

type JsonRecord = Record<string, unknown>;
type UsageEvent = { tokens: number; inputTokens: number; outputTokens: number; costUsd: number | null };
type ModelCallRecord = {
	stage?: "memory_capture" | "claim_support_review" | "workflow";
	scenarioId?: string;
	traceId?: string;
	startedAt?: string;
	status?: string;
	error?: string;
	usage: UsageEvent[];
};
type LegacyRun = {
	group: string;
	scenarioId: string;
	status: string;
	modelCalls: ModelCallRecord[];
};
type WorkflowRun = { group: string; status: string; modelCalls: ModelCallRecord[] };

/** Detects and accounts for one supported immutable artifact schema. */
export function accountSyntheticUserArtifact(
	value: unknown,
	sourceFile: string,
	sourceSha256: string,
): SyntheticUserArtifactAccounting {
	const root = recordAt(value, "artifact");
	if (Array.isArray(root.runs) && root.totals !== undefined) return accountLegacyPilot(root, sourceFile, sourceSha256);
	if (Array.isArray(root.workflowRuns) && Array.isArray(root.modelCalls) && root.counts !== undefined) {
		return accountPhase23(root, sourceFile, sourceSha256);
	}
	throw new Error("synthetic_user_accounting_artifact_schema_unsupported");
}

/** Creates a two-family ledger while keeping each source's accounting boundary intact. */
export function createSyntheticUserAccountingLedger(
	artifacts: readonly SyntheticUserArtifactAccounting[],
): SyntheticUserAccountingLedger {
	return { ledgerVersion: "1.0.0", dataBoundary: "synthetic_user_benchmark_only", artifacts };
}

function accountLegacyPilot(root: JsonRecord, sourceFile: string, sourceSha256: string): SyntheticUserArtifactAccounting {
	const runs = arrayAt(root, "runs").map((value, index) => legacyRunAt(value, `runs[${index}]`));
	const totals = recordAt(root.totals, "totals");
	const retrievalComparisons = arrayAt(root, "retrievalComparisons");
	const ordinaryRuns = runs.filter(({ group }) => group === "M0" || group === "M1" || group === "M2");
	const comparisonRuns = runs.filter(({ group }) => group === "R0" || group === "R1");
	const workflowCalls = runs.flatMap(({ modelCalls }) => modelCalls);
	const events = workflowCalls.flatMap(({ usage }) => usage);
	const workflowTotals = tokenTotals(events);
	const expectedCallCount = integerAt(totals, "modelCallCount");
	const expectedEventCount = integerAt(totals, "usageEventCount");
	const checks = [
		assertEqual(runs.length, 31, "legacy_runs_31"),
		assertEqual(ordinaryRuns.length, 27, "legacy_ordinary_workflows_27"),
		assertEqual(comparisonRuns.length, 4, "legacy_comparison_runs_4"),
		assertEqual(retrievalComparisons.length, 4, "legacy_retrieval_comparison_summaries_4"),
		assertEqual(integerAt(totals, "completedWorkflowRuns"), 27, "legacy_completed_workflows_27"),
		assertEqual(integerAt(totals, "completedRetrievalComparisons"), 4, "legacy_completed_comparisons_4"),
		assertEqual(expectedCallCount, 52, "legacy_model_calls_52"),
		assertEqual(expectedEventCount, 52, "legacy_usage_events_52"),
		assertEqual(events.length, expectedEventCount, "legacy_usage_event_sum_matches_totals"),
		assertEqual(workflowTotals.input, integerAt(totals, "inputTokens"), "legacy_input_tokens_match_totals"),
		assertEqual(workflowTotals.output, integerAt(totals, "outputTokens"), "legacy_output_tokens_match_totals"),
		assertEqual(workflowTotals.total, integerAt(totals, "totalTokens"), "legacy_total_tokens_match_totals"),
	];
	const extractionSummary = root.extractionSummary === undefined ? undefined : recordAt(root.extractionSummary, "extractionSummary");
	const supplementalAggregates = extractionSummary === undefined ? [] : [{
		stage: "memory_capture" as const,
		usageEventCount: integerAt(extractionSummary, "extractionUsageEvents"),
		inputTokens: integerAt(extractionSummary, "inputTokens"),
		outputTokens: integerAt(extractionSummary, "outputTokens"),
		totalTokens: integerAt(extractionSummary, "totalTokens"),
		includedInPrimaryUsageTotals: false as const,
	}];
	const statuses = statusDistribution(runs);
	const callStatuses = statusDistribution(workflowCalls);
	return {
		artifactFamily: "legacy-pilot-v1", schemaVersion: "v1", sourceFile, sourceSha256,
		counts: {
			scenarioCount: new Set(runs.map(({ scenarioId }) => scenarioId)).size,
			captureTurnCount: null,
			ordinaryWorkflowRunCount: ordinaryRuns.length,
			comparisonRunCount: comparisonRuns.length,
			runRecordCount: runs.length,
			retrievalComparisonSummaryCount: retrievalComparisons.length,
			modelCallRecordCount: workflowCalls.length,
			modelCallCount: expectedCallCount,
			providerUsageEventCount: events.length,
		},
		workflowStatusDistribution: statuses,
		comparisonStatusDistribution: statusDistribution(comparisonRuns),
		modelCallStatusDistribution: callStatuses,
		missingUsageCallCount: workflowCalls.filter(({ usage }) => usage.length === 0).length,
		failedWorkflowRunCount: ordinaryRuns.filter(({ status }) => status === "failed" || status === "error").length,
		failedComparisonRunCount: comparisonRuns.filter(({ status }) => status === "failed" || status === "error").length,
		failedModelCallRecordCount: workflowCalls.filter(({ status }) => status === "failed" || status === "error").length,
		timeoutWorkflowRunCount: ordinaryRuns.filter(({ status }) => status === "timeout").length,
		timeoutComparisonRunCount: comparisonRuns.filter(({ status }) => status === "timeout").length,
		timeoutModelCallRecordCount: workflowCalls.filter(({ status, error }) => status === "timeout" || error === "timeout").length,
		stages: [{ stage: "workflow", source: "run_model_calls", includedInPrimaryUsageTotals: true,
			modelCallCount: expectedCallCount, providerUsageEventCount: events.length,
			inputTokens: workflowTotals.input, outputTokens: workflowTotals.output, totalTokens: workflowTotals.total }],
		tokens: {
			...workflowTotals,
			totalMinusInputOutput: workflowTotals.total - workflowTotals.input - workflowTotals.output,
			usageBreakdownStatus: workflowTotals.total === workflowTotals.input + workflowTotals.output
				? "input_output_matches_total"
				: "usage_breakdown_unresolved",
		},
		cost: costOf(events),
		traceAudit: {
			traceIdCount: 0, reusedTraceIdGroupCount: 0, rowsInReusedTraceIdGroups: 0, excessRowsFromTraceReuse: 0,
			stableCallKeyStrategy: "legacy-source-array-location-no-deduplication",
			duplicateStableCallKeyCount: null, nestedWorkflowCallMatchCount: null,
		},
		consistency: { status: "passed", checks }, supplementalAggregates,
	};
}

function accountPhase23(root: JsonRecord, sourceFile: string, sourceSha256: string): SyntheticUserArtifactAccounting {
	const counts = recordAt(root.counts, "counts");
	const workflowRuns = arrayAt(root, "workflowRuns").map((value, index) => workflowRunAt(value, `workflowRuns[${index}]`));
	const calls = arrayAt(root, "modelCalls").map((value, index) => modelCallAt(value, `modelCalls[${index}]`));
	const events = calls.flatMap(({ usage }) => usage);
	const byStage = new Map<string, ModelCallRecord[]>();
	for (const call of calls) {
		const stage = call.stage;
		if (stage === undefined) throw new Error("synthetic_user_accounting_model_call_stage_missing");
		const stageCalls = byStage.get(stage) ?? [];
		stageCalls.push(call);
		byStage.set(stage, stageCalls);
	}
	const stableKeys = new Set<string>();
	const traceCounts = new Map<string, number>();
	let duplicateStableCallKeyCount = 0;
	for (const call of calls) {
		if (call.traceId === undefined || call.startedAt === undefined || call.stage === undefined) {
			throw new Error("synthetic_user_accounting_stable_call_fields_missing");
		}
		const key = `${call.traceId}\u0000${call.stage}\u0000${call.startedAt}`;
		if (stableKeys.has(key)) duplicateStableCallKeyCount++;
		stableKeys.add(key);
		traceCounts.set(call.traceId, (traceCounts.get(call.traceId) ?? 0) + 1);
	}
	if (duplicateStableCallKeyCount > 0) throw new Error("synthetic_user_accounting_stable_call_key_conflict");
	const nestedWorkflowCalls = workflowRuns.flatMap(({ modelCalls }) => modelCalls);
	const topLevelWorkflowCalls = byStage.get("workflow") ?? [];
	const topLevelWorkflowKeys = new Set(topLevelWorkflowCalls.map(callKey));
	const matchedNestedCallKeys = new Set<string>();
	let nestedWorkflowCallMatchCount = 0;
	for (const call of nestedWorkflowCalls) {
		const key = callKey(call);
		if (!topLevelWorkflowKeys.has(key) || matchedNestedCallKeys.has(key)) {
			throw new Error("synthetic_user_accounting_nested_workflow_call_unmatched");
		}
		matchedNestedCallKeys.add(key);
		nestedWorkflowCallMatchCount++;
	}
	if (nestedWorkflowCallMatchCount !== topLevelWorkflowCalls.length) {
		throw new Error("synthetic_user_accounting_nested_workflow_call_count_mismatch");
	}
	const stages = [...byStage.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([stage, stageCalls]) => {
		const stageEvents = stageCalls.flatMap(({ usage }) => usage);
		const totals = tokenTotals(stageEvents);
		return {
		stage, source: "top_level_model_calls" as const,
			includedInPrimaryUsageTotals: true, modelCallCount: stageCalls.length,
			providerUsageEventCount: stageEvents.length, inputTokens: totals.input,
			outputTokens: totals.output, totalTokens: totals.total,
		};
	});
	const totalTokens = tokenTotals(events);
	const callStatusDistribution = statusDistribution(calls);
	const checks = [
		assertEqual(integerAt(counts, "scenarios"), 9, "phase23_scenarios_9"),
		assertEqual(integerAt(counts, "captureTurns"), 28, "phase23_capture_turns_28"),
		assertEqual(integerAt(counts, "workflows"), workflowRuns.length, "phase23_workflow_count_matches_records"),
		assertEqual(workflowRuns.length, 41, "phase23_workflow_runs_41"),
		assertEqual(calls.length, 95, "phase23_top_level_model_calls_95"),
		assertEqual(events.length, 95, "phase23_usage_events_95"),
		assertEqual(byStage.get("memory_capture")?.length ?? 0, 28, "phase23_memory_capture_calls_28"),
		assertEqual(byStage.get("workflow")?.length ?? 0, 41, "phase23_workflow_calls_41"),
		assertEqual(byStage.get("claim_support_review")?.length ?? 0, 26, "phase23_claim_review_calls_26"),
		assertEqual(nestedWorkflowCallMatchCount, 41, "phase23_nested_calls_match_top_level"),
		assertEqual(duplicateStableCallKeyCount, 0, "phase23_stable_call_keys_unique"),
		assertEqual(totalTokens.input, 73285, "phase23_input_tokens_match_audit"),
		assertEqual(totalTokens.output, 37264, "phase23_output_tokens_match_audit"),
		assertEqual(totalTokens.total, 114372, "phase23_total_tokens_match_audit"),
	];
	const repeatedTraces = [...traceCounts.values()].filter((count) => count > 1);
	const workflowsByGroup = new Map<string, number>();
	for (const run of workflowRuns) workflowsByGroup.set(run.group, (workflowsByGroup.get(run.group) ?? 0) + 1);
	for (const [group, expected] of [["M0", 9], ["M1", 9], ["M2", 9], ["R0", 7], ["R1", 7]] as const) {
		checks.push(assertEqual(workflowsByGroup.get(group) ?? 0, expected, `phase23_${group}_workflows_${expected}`));
	}
	return {
		artifactFamily: "phase2.3-validation-v1", schemaVersion: "v1", sourceFile, sourceSha256,
		counts: {
			scenarioCount: integerAt(counts, "scenarios"), captureTurnCount: integerAt(counts, "captureTurns"),
			ordinaryWorkflowRunCount: workflowRuns.filter(({ group }) => group === "M0" || group === "M1" || group === "M2").length,
			comparisonRunCount: workflowRuns.filter(({ group }) => group === "R0" || group === "R1").length,
			runRecordCount: workflowRuns.length, retrievalComparisonSummaryCount: 0,
			modelCallRecordCount: calls.length, modelCallCount: calls.length, providerUsageEventCount: events.length,
		},
		workflowStatusDistribution: statusDistribution(workflowRuns),
		comparisonStatusDistribution: statusDistribution(workflowRuns.filter(({ group }) => group === "R0" || group === "R1")),
		modelCallStatusDistribution: callStatusDistribution,
		missingUsageCallCount: calls.filter(({ usage }) => usage.length === 0).length,
		failedWorkflowRunCount: workflowRuns.filter(({ group, status }) =>
			(group === "M0" || group === "M1" || group === "M2") && (status === "failed" || status === "error"),
		).length,
		failedComparisonRunCount: workflowRuns.filter(({ group, status }) =>
			(group === "R0" || group === "R1") && (status === "failed" || status === "error"),
		).length,
		failedModelCallRecordCount: calls.filter(({ status }) => status === "failed" || status === "error").length,
		timeoutWorkflowRunCount: workflowRuns.filter(({ group, status }) =>
			(group === "M0" || group === "M1" || group === "M2") && status === "timeout",
		).length,
		timeoutComparisonRunCount: workflowRuns.filter(({ group, status }) =>
			(group === "R0" || group === "R1") && status === "timeout",
		).length,
		timeoutModelCallRecordCount: calls.filter(({ status, error }) => status === "timeout" || error === "timeout").length,
		stages, tokens: {
			...totalTokens,
			totalMinusInputOutput: totalTokens.total - totalTokens.input - totalTokens.output,
			usageBreakdownStatus: totalTokens.total === totalTokens.input + totalTokens.output
				? "input_output_matches_total"
				: "usage_breakdown_unresolved",
		},
		cost: costOf(events),
		traceAudit: {
			traceIdCount: traceCounts.size, reusedTraceIdGroupCount: repeatedTraces.length,
			rowsInReusedTraceIdGroups: repeatedTraces.reduce((sum, count) => sum + count, 0),
			excessRowsFromTraceReuse: repeatedTraces.reduce((sum, count) => sum + count - 1, 0),
			stableCallKeyStrategy: "traceId+stage+startedAt", duplicateStableCallKeyCount,
			nestedWorkflowCallMatchCount,
		},
		consistency: { status: "passed", checks }, supplementalAggregates: [],
	};
}

function legacyRunAt(value: unknown, path: string): LegacyRun {
	const run = recordAt(value, path);
	return {
		group: stringAt(run, "group", path), scenarioId: stringAt(run, "scenarioId", path),
		status: stringAt(run, "status", path),
		modelCalls: arrayAt(run, "modelCalls", path).map((call, index) => modelCallAt(call, `${path}.modelCalls[${index}]`)),
	};
}

function workflowRunAt(value: unknown, path: string): WorkflowRun {
	const run = recordAt(value, path);
	return {
		group: stringAt(run, "group", path), status: stringAt(run, "status", path),
		modelCalls: arrayAt(run, "modelCalls", path).map((call, index) => modelCallAt(call, `${path}.modelCalls[${index}]`)),
	};
}

function modelCallAt(value: unknown, path: string): ModelCallRecord {
	const call = recordAt(value, path);
	const stage = stageAt(call.stage, path);
	const scenarioId = optionalStringAt(call, "scenarioId", path);
	const traceId = optionalStringAt(call, "traceId", path);
	const startedAt = optionalStringAt(call, "startedAt", path);
	const status = optionalStringAt(call, "status", path);
	const error = optionalStringAt(call, "error", path);
	const usage = arrayAt(call, "usage", path).map((event, index) => usageEventAt(event, `${path}.usage[${index}]`));
	return {
		...(stage === undefined ? {} : { stage }),
		...(scenarioId === undefined ? {} : { scenarioId }),
		...(traceId === undefined ? {} : { traceId }),
		...(startedAt === undefined ? {} : { startedAt }),
		...(status === undefined ? {} : { status }),
		...(error === undefined ? {} : { error }),
		usage,
	};
}

function stageAt(value: unknown, path: string): ModelCallRecord["stage"] {
	switch (value) {
		case "memory_capture":
		case "claim_support_review":
		case "workflow":
			return value;
		case undefined:
			return undefined;
		default:
			throw new Error(`synthetic_user_accounting_stage_invalid:${path}.stage`);
	}
}

function usageEventAt(value: unknown, path: string): UsageEvent {
	const event = recordAt(value, path);
	return {
		tokens: integerAt(event, "tokens", path),
		inputTokens: integerAt(event, "inputTokens", path),
		outputTokens: integerAt(event, "outputTokens", path),
		costUsd: event.costUsd === null ? null : finiteNonNegativeAt(event, "costUsd", path),
	};
}

function callKey(call: ModelCallRecord): string {
	if (call.traceId === undefined || call.stage === undefined || call.startedAt === undefined) {
		throw new Error("synthetic_user_accounting_stable_call_fields_missing");
	}
	return `${call.traceId}\u0000${call.stage}\u0000${call.startedAt}`;
}

function tokenTotals(events: readonly UsageEvent[]): { input: number; output: number; total: number } {
	return {
		input: events.reduce((sum, { inputTokens }) => sum + inputTokens, 0),
		output: events.reduce((sum, { outputTokens }) => sum + outputTokens, 0),
		total: events.reduce((sum, { tokens }) => sum + tokens, 0),
	};
}

function statusDistribution(values: readonly { status?: string }[]): { status: string; count: number }[] {
	const counts = new Map<string, number>();
	for (const value of values) {
		const status = value.status ?? "unavailable";
		counts.set(status, (counts.get(status) ?? 0) + 1);
	}
	return [...counts.entries()].sort(([left], [right]) => left.localeCompare(right))
		.map(([status, count]) => ({ status, count }));
}

function costOf(events: readonly UsageEvent[]): SyntheticUserArtifactAccounting["cost"] {
	const available = events.filter(({ costUsd }) => costUsd !== null);
	if (available.length === 0) return { availability: "unavailable", usd: null };
	const usd = available.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0);
	return { availability: available.length === events.length ? "available" : "partial", usd };
}

function assertEqual(actual: number, expected: number, check: string): string {
	if (actual !== expected) throw new Error(`synthetic_user_accounting_check_failed:${check}:${actual}:${expected}`);
	return check;
}

function recordAt(value: unknown, path: string): JsonRecord {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`synthetic_user_accounting_object_invalid:${path}`);
	return value as JsonRecord;
}

function arrayAt(record: JsonRecord, key: string, path = "artifact"): unknown[] {
	const value = record[key];
	if (!Array.isArray(value)) throw new Error(`synthetic_user_accounting_array_invalid:${path}.${key}`);
	return value;
}

function optionalStringAt(record: JsonRecord, key: string, path: string): string | undefined {
	const value = record[key];
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new Error(`synthetic_user_accounting_string_invalid:${path}.${key}`);
	return value;
}

function stringAt(record: JsonRecord, key: string, path: string): string {
	const value = record[key];
	if (typeof value !== "string") throw new Error(`synthetic_user_accounting_string_invalid:${path}.${key}`);
	return value;
}

function integerAt(record: JsonRecord, key: string, path = "artifact"): number {
	const value = record[key];
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
		throw new Error(`synthetic_user_accounting_integer_invalid:${path}.${key}`);
	}
	return value;
}

function finiteNonNegativeAt(record: JsonRecord, key: string, path: string): number {
	const value = record[key];
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
		throw new Error(`synthetic_user_accounting_number_invalid:${path}.${key}`);
	}
	return value;
}
