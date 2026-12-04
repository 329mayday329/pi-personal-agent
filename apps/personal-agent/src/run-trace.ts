// Records workflow steps using summaries that exclude prompt, source and tool contents.

import { createHash } from "node:crypto";
import type { MemoryKind, MemoryReference } from "./long-term-memory.ts";
import { CALENDAR_REQUEST } from "./calendar-action.ts";
import {
	CODING_DIFF, CODING_PATCH_APPLY, CODING_PATCH_PREVIEW, CODING_STATUS, CODING_TEST_REQUEST, CODING_TEST_STATUS,
	JAVA_READ, JAVA_SEARCH, REPO_READ, REPO_SEARCH,
	type ModelUsage, type ToolOutput,
} from "./runtime-tools.ts";

type StepBase = { id: number; dependsOn: number[]; elapsedMs: number };
export type PlanCause = "initial" | "blocked" | "new_evidence" | "review_requested" | "invalid_plan";
type PlanEvent =
	| { kind: "plan"; revision: number; cause: PlanCause; tasks: { id: string; dependsOn: string[]; role?: "code" | "test" | "review" }[] }
	| { kind: "delegate"; revision: number; taskId: string }
	| { kind: "finding"; revision: number; taskId: string; outcome: "verified" | "blocked" | "unverified"; evidenceCount: number }
	| { kind: "quality"; outcome: "accepted" | "revise" | "partial" };
export type MemoryChoice = MemoryReference & { kind: MemoryKind; reasons: string[] };
type ToolAction = { name: "search"; queryLength: number; queryHash?: string } |
	{ name: "read"; pathHash: string; startLine: number; endLine: number } |
	{ name: "calendar-preview" | "calendar-write" | "daily-intelligence" | "coding-status" | "coding-diff" |
		"patch-preview" | "patch-apply" | "test-request" | "test-status" | "unknown" };
type ToolObservation = { kind: "returned"; lines: number; chars: number; digest?: string } |
	{ kind: "failed"; reason: "denied" | "invalid_input" | "unavailable" | "execution_failed" };
export type RunStep =
	| (StepBase & { kind: "context"; memories: MemoryChoice[]; preferences: string[] })
	| (StepBase & { kind: "model"; usage: ModelUsage })
	| (StepBase & { kind: "tool"; action: ToolAction; observation: ToolObservation; result?: "completed" | "failed" })
	| (StepBase & { kind: "finish"; outcome: string })
	| (StepBase & PlanEvent);
export type RepoSnapshot = { revision: string; clean: boolean };
export type TaskRun = { repository: RepoSnapshot | null; steps: RunStep[] };
export type RunReview = { outcome: "accepted" | "needs_correction"; missingEvidence: boolean; corrections: number; reward?: number };
export type RunTraceCheckpoint = { steps: RunStep[]; nextId: number; lastModel: number };

export class RunTrace {
	readonly #steps: RunStep[];
	#nextId = 2;
	#lastModel = 1;

	constructor(memories: MemoryChoice[], preferences: string[], checkpoint?: RunTraceCheckpoint) {
		this.#steps = checkpoint?.steps ?? [{ id: 1, dependsOn: [], elapsedMs: 0, kind: "context", memories, preferences }];
		this.#nextId = checkpoint?.nextId ?? 2;
		this.#lastModel = checkpoint?.lastModel ?? 1;
	}

	checkpoint(): RunTraceCheckpoint {
		return { steps: this.#steps, nextId: this.#nextId, lastModel: this.#lastModel };
	}

	model(usage: ModelUsage, parent?: number): number {
		if (parent !== undefined) {
			const id = this.#nextId++;
			this.#steps.push({ id, dependsOn: [parent], elapsedMs: 0, kind: "model", usage });
			return id;
		}
		const dependencies = this.#steps.filter((step) => step.id >= this.#lastModel).map(({ id }) => id);
		this.#lastModel = this.#nextId++;
		this.#steps.push({ id: this.#lastModel, dependsOn: dependencies, elapsedMs: 0, kind: "model", usage });
		return this.#lastModel;
	}

	startTool(name: string, args: unknown, parent?: number): (output: ToolOutput, elapsedMs: number) => void {
		const id = this.#nextId++;
		const dependsOn = [parent ?? this.#lastModel];
		const action = toolAction(name, args);
		return (output, elapsedMs) => {
			this.#steps.push({
				id, dependsOn, elapsedMs, kind: "tool", action, observation: toolObservation(output, action),
				result: output.isError ? "failed" : "completed",
			});
		};
	}

	planning(event: PlanEvent, dependsOn: number[], elapsedMs = 0): number {
		const id = this.#nextId++;
		this.#steps.push({ id, dependsOn, elapsedMs, ...event });
		return id;
	}

	children(parent: number): number[] {
		return this.#steps.filter(({ dependsOn }) => dependsOn.length === 1 && dependsOn[0] === parent).map(({ id }) => id);
	}

	finish(repository: RepoSnapshot | null, outcome: string, elapsedMs: number): TaskRun {
		this.#steps.sort((left, right) => left.id - right.id);
		this.#steps.push({ id: this.#nextId, dependsOn: this.#steps.map(({ id }) => id), elapsedMs, kind: "finish", outcome });
		return { repository, steps: this.#steps };
	}
}

export function taskFingerprint(message: string): string {
	return createHash("sha256").update(message.trim().replace(/\s+/g, " ")).digest("hex");
}

export function replayRun(
	run: TaskRun,
	observe: (step: Extract<RunStep, { kind: "tool" }>) => ToolObservation = (step) => step.observation,
): { outcome: string; toolSteps: number; divergences: number[] } {
	const seen = new Set<number>();
	const divergences: number[] = [];
	let outcome = "incomplete";
	let toolSteps = 0;
	for (const step of run.steps) {
		if (seen.has(step.id) || step.dependsOn.some((id) => !seen.has(id))) {
			divergences.push(step.id);
			continue;
		}
		if (step.kind === "tool") {
			toolSteps++;
			const actual = observe(step);
			const expected = step.observation;
			if (actual.kind === "failed"
				? expected.kind !== "failed" || actual.reason !== expected.reason
				: expected.kind !== "returned" || actual.lines !== expected.lines || actual.chars !== expected.chars ||
					(expected.digest !== undefined && actual.digest !== expected.digest)) {
				divergences.push(step.id);
			}
		}
		if (step.kind === "finish") outcome = step.outcome;
		seen.add(step.id);
	}
	return { outcome, toolSteps, divergences };
}

function toolAction(name: string, args: unknown): ToolAction {
	if (name === CODING_STATUS) return { name: "coding-status" };
	if (name === CODING_DIFF) return { name: "coding-diff" };
	if (name === CODING_PATCH_PREVIEW) return { name: "patch-preview" };
	if (name === CODING_PATCH_APPLY) return { name: "patch-apply" };
	if (name === CODING_TEST_REQUEST) return { name: "test-request" };
	if (name === CODING_TEST_STATUS) return { name: "test-status" };
	if (name === CALENDAR_REQUEST) return { name: "calendar-preview" };
	if (name === "calendar-write" || name === "daily-intelligence") return { name };
	// Tool args arrive from the model-facing IPC bridge and can be malformed.
	if (args !== null && typeof args === "object") {
		if ((name === JAVA_SEARCH || name === REPO_SEARCH) && "query" in args && typeof args.query === "string") {
			return { name: "search", queryLength: args.query.length, queryHash: createHash("sha256").update(args.query).digest("hex") };
		}
		if ((name === JAVA_READ || name === REPO_READ) && "path" in args && typeof args.path === "string" &&
			"startLine" in args && typeof args.startLine === "number" && "endLine" in args && typeof args.endLine === "number" &&
			Number.isSafeInteger(args.startLine) && Number.isSafeInteger(args.endLine)) {
			return { name: "read", pathHash: createHash("sha256").update(args.path).digest("hex"),
				startLine: args.startLine, endLine: args.endLine };
		}
	}
	return { name: "unknown" };
}

function toolObservation(output: ToolOutput, action: ToolAction): ToolObservation {
	if (!output.isError) {
		const digest = action.name === "read" || action.name === "search" ? createHash("sha256").update(output.text).digest("hex") : undefined;
		return { kind: "returned", lines: output.text.split("\n").length, chars: output.text.length, digest };
	}
	switch (output.text) {
		case "invalid_source":
		case "此任务未授权该工具。":
			return { kind: "failed", reason: "denied" };
		case "source_unavailable":
		case "source_too_large":
			return { kind: "failed", reason: "unavailable" };
		case "工具执行失败。":
			return { kind: "failed", reason: "execution_failed" };
		default:
			return { kind: "failed", reason: "invalid_input" };
	}
}
