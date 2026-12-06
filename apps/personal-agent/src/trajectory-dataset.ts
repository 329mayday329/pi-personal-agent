// Assesses collected runs and emits a source-free dataset of replayable tool observations.

import { createHash } from "node:crypto";
import type { ContextBlockMetadata, ContextPacketMetadata } from "./context-packet.ts";
import { replayRun, type RunStep } from "./run-trace.ts";
import { sandboxExecutionSummaryOf, type SandboxExecutionSummary } from "./sandbox-result.ts";
import type { TrajectoryStore } from "./trajectory-store.ts";

type ExportedRun = ReturnType<TrajectoryStore["exportRuns"]>[number];
type Issue = "missing_trace" | "invalid_dependencies" | "missing_baseline" | "missing_profile" | "missing_tool_fingerprints" |
	"too_few_tool_steps" | "missing_review" | "review_rejected" | "missing_coding_steps" | "missing_sandbox_metrics";

export function assessTrajectoryDataset(runs: ExportedRun[]) {
	const issues: Partial<Record<Issue, number>> = {};
	const assessments = runs.map((run) => {
		const trace = run.run;
		const replay = trace && replayRun(trace);
		const last = trace?.steps.at(-1);
		const repositoryTask = run.taskKind === "repo-research" || run.taskKind === "repo-coding" || run.taskKind === "java-research";
		const revision = run.workspace?.baseline ?? (trace?.repository?.clean ? trace.repository.revision : null);
		const found: Issue[] = [];
		if (!trace || last?.kind !== "finish") found.push("missing_trace");
		else if (replay?.divergences.length || replay?.outcome !== run.finalOutcome) found.push("invalid_dependencies");
		if (repositoryTask && revision === null) found.push("missing_baseline");
		if (!run.profileCaptured) found.push("missing_profile");
		if (trace?.steps.some((step) => step.kind === "tool" &&
			(step.action.name === "unknown" || (step.action.name === "search" && !step.action.queryHash) ||
			(step.observation.kind === "returned" && !step.observation.digest)))) {
			found.push("missing_tool_fingerprints");
		}
		if ((replay?.toolSteps ?? 0) < 2) found.push("too_few_tool_steps");
		if (run.taskKind === "repo-coding") {
			const codingActions = trace?.steps.filter((step) => step.kind === "coding_action") ?? [];
			const actions = new Set(codingActions.map(({ action, outcome }) => `${action}:${outcome}`));
			if (!(actions.has("implement:completed") && actions.has("select_test:approval_required") &&
				actions.has("execute_test:passed") && actions.has("review:accepted"))) found.push("missing_coding_steps");
			const passingTest = codingActions.find(({ action, outcome }) => action === "execute_test" && outcome === "passed");
			if (passingTest !== undefined && sandboxExecutionSummaryOf(passingTest.sandbox) === undefined) {
				found.push("missing_sandbox_metrics");
			}
		}
		if (run.feedback === null) found.push("missing_review");
		else if (run.feedback.outcome !== "accepted" || run.feedback.missingEvidence || run.feedback.corrections !== 0 ||
			(run.feedback.reward !== undefined && run.feedback.reward < 0.7)) found.push("review_rejected");
		for (const issue of found) issues[issue] = (issues[issue] ?? 0) + 1;
		return {
			runId: run.runId, ready: found.length === 0, issues: found, toolSteps: replay?.toolSteps ?? 0,
			divergences: replay?.divergences ?? [], revision,
		};
	});
	return { schemaVersion: 2, checked: runs.length, ready: assessments.filter(({ ready }) => ready).length, issues, assessments };
}

export function trajectoryJsonl(runs: ExportedRun[]): string {
	const { assessments } = assessTrajectoryDataset(runs);
	const rows = [];
	for (const [index, run] of runs.entries()) {
		const assessment = assessments[index]!;
		if (!assessment.ready || run.run === undefined) continue;
		const taskNumbers = new Map<string, number>();
		for (const step of run.run.steps) {
			if (step.kind === "plan") for (const { id } of step.tasks) {
				if (!taskNumbers.has(id)) taskNumbers.set(id, taskNumbers.size + 1);
			}
		}
		rows.push(JSON.stringify({
			schemaVersion: 5,
			runId: run.runId,
			taskKind: run.taskKind,
			projectHash: run.projectId === null ? null : createHash("sha256").update(run.projectId).digest("hex"),
			caseHash: run.caseId === null ? null : createHash("sha256").update(run.caseId).digest("hex"),
			repositoryRevision: assessment.revision,
			profileVersions: run.profileVersions,
			outcome: run.finalOutcome,
			feedback: run.feedback,
			reward: run.reward,
			elapsedMs: run.elapsedMs,
			steps: run.run.steps.map((step) => datasetStep(step, taskNumbers)),
		}));
	}
	return rows.length ? `${rows.join("\n")}\n` : "";
}

function datasetStep(step: RunStep, taskNumbers: ReadonlyMap<string, number>) {
	const base = { id: step.id, kind: step.kind, dependsOn: step.dependsOn, elapsedMs: step.elapsedMs };
	switch (step.kind) {
		case "context":
			return { ...base, memoryCount: step.memories.length, preferenceCount: step.preferences.length,
				retrieval: step.retrieval ?? null,
				context: contextPacketSummary(step.packet),
				phaseContexts: (step.phasePackets ?? []).map(contextPacketSummary) };
		case "model":
			return { ...base, usage: step.usage };
		case "tool":
			return { ...base, action: step.action, observation: step.observation, result: step.result };
		case "plan":
			return { ...base, revision: step.revision, cause: step.cause,
				nodes: step.tasks.map(({ id, dependsOn }) => ({ task: taskNumbers.get(id), dependsOn: dependsOn.map((parent) => taskNumbers.get(parent)) })) };
		case "delegate":
			return { ...base, revision: step.revision, task: taskNumbers.get(step.taskId) };
		case "finding":
			return { ...base, revision: step.revision, task: taskNumbers.get(step.taskId), outcome: step.outcome, evidenceCount: step.evidenceCount };
		case "coding_action":
			const sandbox = sandboxExecutionSummaryOf(step.sandbox);
			return { ...base, revision: step.revision, task: taskNumbers.get(step.taskId), role: step.role,
				action: step.action, inputDigest: step.inputDigest, outcome: step.outcome,
				resultDigest: step.resultDigest, resultLength: step.resultLength,
				...(sandbox === undefined ? {} : { sandbox: datasetSandboxSummary(sandbox) }) };
		case "quality":
		case "finish":
			return { ...base, outcome: step.outcome };
	}
}

function datasetSandboxSummary(sandbox: SandboxExecutionSummary) {
	return {
		attemptId: sandbox.attemptId,
		workspaceDigest: sandbox.workspaceDigest,
		approvedDigest: sandbox.approvedDigest,
		imageDigest: sandbox.imageDigest,
		policyVersion: sandbox.policyVersion,
		commandProfile: sandbox.commandProfile,
		exitCode: sandbox.exitCode,
		elapsedMs: sandbox.elapsedMs,
		timedOut: sandbox.timedOut,
		oomKilled: sandbox.oomKilled,
		resourceUsage: sandbox.resourceUsage,
		counts: sandbox.counts,
		artifactCount: sandbox.artifactReferences.length,
		artifactCollectionWarning: sandbox.artifactCollectionWarning,
		cleanupStatus: sandbox.cleanupStatus,
		cleanupErrors: sandbox.cleanupErrors,
	};
}

function contextPacketSummary(packet: ContextPacketMetadata | undefined) {
	if (packet === undefined) return null;
	return {
		phase: packet.phase,
		contextHash: packet.contextHash,
		totalTokenEstimate: packet.totalTokenEstimate,
		blocks: packet.blocks.map(safeBlockMetadata),
		budget: packet.budget === undefined ? null : {
			maxInputTokens: packet.budget.maxInputTokens,
			maxOutputTokens: packet.budget.maxOutputTokens,
			safetyMarginTokens: packet.budget.safetyMarginTokens,
			availableTokens: packet.budget.availableTokens,
			usedTokens: packet.budget.usedTokens,
			overBudget: packet.budget.overBudget,
			omittedBlocks: packet.budget.omittedBlocks.map(safeBlockMetadata),
		},
		compression: packet.compression === undefined ? null : {
			level: packet.compression.level,
			cacheHits: packet.compression.cacheHits,
			cacheMisses: packet.compression.cacheMisses,
			availableTokens: packet.compression.availableTokens,
			usageRatio: packet.compression.usageRatio,
			inputTokens: packet.compression.inputTokens,
			outputTokens: packet.compression.outputTokens,
			removedBlocks: packet.compression.removedBlocks.map(safeBlockMetadata),
			changedBlocks: packet.compression.changedBlocks.map(({ originalHash, compressedHash, removedLines }) => ({
				originalHash, compressedHash, removedLines,
			})),
		},
	};
}

function safeBlockMetadata(block: ContextBlockMetadata) {
	return {
		kind: block.kind,
		priority: block.priority,
		required: block.required,
		placement: block.placement,
		tokenEstimate: block.tokenEstimate,
		contentHash: block.contentHash,
	};
}
