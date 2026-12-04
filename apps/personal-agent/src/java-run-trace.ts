// Records Java workflow steps using summaries that exclude prompt, source and tool contents.

import { createHash } from "node:crypto";
import type { MemoryKind, MemoryReference } from "./long-term-memory.ts";
import { JAVA_READ, JAVA_SEARCH, type ModelUsage, type ToolOutput } from "./runtime-tools.ts";

type StepBase = { id: number; dependsOn: number[]; elapsedMs: number };
export type MemoryChoice = MemoryReference & { kind: MemoryKind; reasons: string[] };
type ToolAction = { name: "search"; queryLength: number } |
	{ name: "read"; pathHash: string; startLine: number; endLine: number } | { name: "unknown" };
type ToolObservation = { kind: "returned"; lines: number; chars: number } |
	{ kind: "failed"; reason: "denied" | "invalid_input" | "unavailable" | "execution_failed" };
export type JavaStep =
	| (StepBase & { kind: "context"; memories: MemoryChoice[]; preferences: string[] })
	| (StepBase & { kind: "model"; usage: ModelUsage })
	| (StepBase & { kind: "tool"; action: ToolAction; observation: ToolObservation })
	| (StepBase & { kind: "finish"; outcome: string });
export type RepoSnapshot = { revision: string; clean: boolean };
export type JavaRun = { repository: RepoSnapshot | null; steps: JavaStep[] };
export type RunReview = { outcome: "accepted" | "needs_correction"; missingEvidence: boolean; corrections: number };

export class JavaRunTrace {
	readonly #steps: JavaStep[];
	#nextId = 2;
	#lastModel = 1;

	constructor(memories: MemoryChoice[], preferences: string[]) {
		this.#steps = [{ id: 1, dependsOn: [], elapsedMs: 0, kind: "context", memories, preferences }];
	}

	model(usage: ModelUsage): void {
		const dependencies = this.#steps.filter((step) => step.id >= this.#lastModel).map(({ id }) => id);
		this.#lastModel = this.#nextId++;
		this.#steps.push({ id: this.#lastModel, dependsOn: dependencies, elapsedMs: 0, kind: "model", usage });
	}

	startTool(name: string, args: unknown): (output: ToolOutput, elapsedMs: number) => void {
		const id = this.#nextId++;
		const dependsOn = [this.#lastModel];
		const action = toolAction(name, args);
		return (output, elapsedMs) => {
			this.#steps.push({ id, dependsOn, elapsedMs, kind: "tool", action, observation: toolObservation(output) });
		};
	}

	finish(repository: RepoSnapshot | null, outcome: string, elapsedMs: number): JavaRun {
		this.#steps.sort((left, right) => left.id - right.id);
		this.#steps.push({ id: this.#nextId, dependsOn: this.#steps.map(({ id }) => id), elapsedMs, kind: "finish", outcome });
		return { repository, steps: this.#steps };
	}
}

export function taskFingerprint(message: string): string {
	return createHash("sha256").update(message.trim().replace(/\s+/g, " ")).digest("hex");
}

export function replayJavaRun(
	run: JavaRun,
	observe: (step: Extract<JavaStep, { kind: "tool" }>) => ToolObservation = (step) => step.observation,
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
				: expected.kind !== "returned" || actual.lines !== expected.lines || actual.chars !== expected.chars) {
				divergences.push(step.id);
			}
		}
		if (step.kind === "finish") outcome = step.outcome;
		seen.add(step.id);
	}
	return { outcome, toolSteps, divergences };
}

function toolAction(name: string, args: unknown): ToolAction {
	// Tool args arrive from the model-facing IPC bridge and can be malformed.
	if (args !== null && typeof args === "object") {
		if (name === JAVA_SEARCH && "query" in args && typeof args.query === "string") {
			return { name: "search", queryLength: args.query.length };
		}
		if (name === JAVA_READ && "path" in args && typeof args.path === "string" &&
			"startLine" in args && typeof args.startLine === "number" && "endLine" in args && typeof args.endLine === "number" &&
			Number.isSafeInteger(args.startLine) && Number.isSafeInteger(args.endLine)) {
			return { name: "read", pathHash: createHash("sha256").update(args.path).digest("hex"),
				startLine: args.startLine, endLine: args.endLine };
		}
	}
	return { name: "unknown" };
}

function toolObservation(output: ToolOutput): ToolObservation {
	if (!output.isError) return { kind: "returned", lines: output.text.split("\n").length, chars: output.text.length };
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
