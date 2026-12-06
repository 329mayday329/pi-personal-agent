// Records workflow steps using summaries that exclude prompt, source and tool contents.

import { createHash } from "node:crypto";
import type {
	ContextBlockFormat, ContextBlockKind, ContextBlockPlacement, ContextPacketMetadata, ContextPhase,
} from "./context-packet.ts";
import type { MemoryKind, MemoryReference } from "./long-term-memory.ts";
import type { CodingRole } from "./task-graph.ts";
import type { RetrievalRoute } from "./retrieval-router.ts";
import type { SandboxExecutionSummary } from "./sandbox-result.ts";
import { CALENDAR_REQUEST } from "./calendar-action.ts";
import {
	CODING_DIFF, CODING_PATCH_APPLY, CODING_PATCH_PREVIEW, CODING_STATUS, CODING_TEST_REQUEST, CODING_TEST_STATUS,
	JAVA_READ, JAVA_SEARCH, MEMORY_READ, MEMORY_SEARCH, REPO_READ, REPO_SEARCH,
	type ModelUsage, type ToolOutput,
} from "./runtime-tools.ts";

type StepBase = { id: number; dependsOn: number[]; elapsedMs: number };
export type PlanCause = "initial" | "blocked" | "new_evidence" | "review_requested" | "invalid_plan";
type PlanEvent =
	| { kind: "plan"; revision: number; cause: PlanCause; tasks: { id: string; dependsOn: string[]; role?: "code" | "test" | "review" }[] }
	| { kind: "delegate"; revision: number; taskId: string }
	| { kind: "finding"; revision: number; taskId: string; outcome: "verified" | "blocked" | "unverified"; evidenceCount: number }
	| { kind: "coding_action"; revision: number; taskId: string; role: CodingRole;
		action: "implement" | "select_test" | "execute_test" | "review";
		inputDigest: string; outcome: "completed" | "blocked" | "approval_required" | "passed" | "failed" | "no_tests" | "interrupted" | "accepted" | "revise";
		resultDigest: string; resultLength: number; sandbox?: SandboxExecutionSummary }
	| { kind: "quality"; outcome: "accepted" | "revise" | "partial" };
export type MemoryChoice = MemoryReference & { kind: MemoryKind; reasons: string[] };
export type ContextBlockVersion = {
	kind: ContextBlockKind;
	format?: ContextBlockFormat;
	sourceRef?: string;
	sourceVersion?: string;
	contentHash: string;
	priority: number;
	required: boolean;
	placement: ContextBlockPlacement;
};
export type ContextRefreshReport = {
	disposition: "cold" | "hit" | "partial" | "miss";
	reasons: ("profile_changed" | "memory_index_changed" | "workspace_changed" | "phase_changed" | "task_revision_changed")[];
	unchangedBlocks: ContextBlockKind[];
	refreshedBlocks: ContextBlockKind[];
	removedBlocks: ContextBlockKind[];
};
export type ContextCheckpoint = {
	packetId: string;
	contextHash: string;
	phase: ContextPhase;
	profileVersion?: string;
	memoryIndexVersion?: number;
	workspaceRevision?: string;
	taskRevision?: number;
	memoryReferences: MemoryReference[];
	blocks: ContextBlockVersion[];
	refresh: ContextRefreshReport;
};
export type RetrievalTrace = Pick<RetrievalRoute, "level" | "reason" | "scope" | "candidateLimit" | "mmrLambda"> & {
	disposition: "cache_hit" | "cache_miss" | "checkpoint_reuse" | "skipped";
	elapsedMs?: number;
	candidateCount?: number;
	fullTextCandidateCount?: number;
	selectedCount: number;
	selectedTokenEstimate?: number;
};
type ToolAction = { name: "search"; queryLength: number; queryHash?: string } |
	{ name: "read"; pathHash: string; startLine: number; endLine: number } |
	{ name: "memory-search"; queryLength: number; queryHash?: string } |
	{ name: "memory-read"; memoryIdHash: string; version: number } |
	{ name: "patch-preview"; pathHash?: string; beforeLength?: number; afterLength?: number } |
	{ name: "patch-apply"; patchHash?: string } |
	{ name: "calendar-preview" | "calendar-write" | "daily-intelligence" | "coding-status" | "coding-diff" |
		"test-request" | "test-status" | "unknown" };
type ToolObservation = { kind: "returned"; lines: number; chars: number; digest?: string } |
	{ kind: "failed"; reason: "denied" | "invalid_input" | "unavailable" | "execution_failed" | "interrupted" } |
	{ kind: "pending" };
export type RunStep =
	| (StepBase & { kind: "context"; memories: MemoryChoice[]; preferences: string[]; packet?: ContextPacketMetadata;
		phasePackets?: ContextPacketMetadata[]; checkpoint?: ContextCheckpoint; retrieval?: RetrievalTrace })
	| (StepBase & { kind: "model"; usage: ModelUsage })
	| (StepBase & { kind: "tool"; action: ToolAction; observation: ToolObservation; result?: "running" | "completed" | "failed" })
	| (StepBase & { kind: "finish"; outcome: string })
	| (StepBase & PlanEvent);
export type RepoSnapshot = { revision: string; clean: boolean };
export type TaskRun = { repository: RepoSnapshot | null; steps: RunStep[] };
export type RunReview = { outcome: "accepted" | "needs_correction"; missingEvidence: boolean; corrections: number; reward?: number };
export type RunTraceCheckpoint = { steps: RunStep[]; nextId: number; lastModel: number; context?: ContextCheckpoint };

export class RunTrace {
	readonly #steps: RunStep[];
	readonly #onChange?: (checkpoint: RunTraceCheckpoint) => void;
	#contextCheckpoint?: ContextCheckpoint;
	#nextId = 2;
	#lastModel = 1;

	constructor(
		memories: MemoryChoice[], preferences: string[], checkpoint?: RunTraceCheckpoint,
		onChange?: (checkpoint: RunTraceCheckpoint) => void,
	) {
		this.#steps = checkpoint?.steps ?? [{ id: 1, dependsOn: [], elapsedMs: 0, kind: "context", memories, preferences }];
		this.#nextId = checkpoint?.nextId ?? 2;
		this.#lastModel = checkpoint?.lastModel ?? 1;
		this.#onChange = onChange;
		this.#contextCheckpoint = checkpoint?.context ?? this.#contextCheckpointOfLastPacket();
		if (checkpoint !== undefined) {
			for (let index = this.#steps.length - 1; index >= 0; index--) {
				const step = this.#steps[index]!;
				if (step.kind === "finish") this.#steps.splice(index, 1);
				else if (step.kind === "tool" && step.observation.kind === "pending") {
					this.#steps[index] = { ...step, result: "failed", observation: { kind: "failed", reason: "interrupted" } };
				}
			}
			this.#changed();
		}
	}

	checkpoint(): RunTraceCheckpoint {
		return {
			steps: this.#steps,
			nextId: this.#nextId,
			lastModel: this.#lastModel,
			...(this.#contextCheckpoint === undefined ? {} : { context: this.#contextCheckpoint }),
		};
	}

	setContextPacket(packet: ContextPacketMetadata): void {
		const context = this.#steps[0];
		if (context?.kind !== "context") return;
		this.#contextCheckpoint = contextCheckpointOf(packet, context.memories, this.#contextCheckpoint);
		if (context.packet === undefined) {
			this.#steps[0] = { ...context, packet, checkpoint: this.#contextCheckpoint };
			this.#changed();
			return;
		}
		if (context.packet.packetId === packet.packetId) {
			this.#steps[0] = { ...context, packet, checkpoint: this.#contextCheckpoint };
			this.#changed();
			return;
		}
		const phasePackets = context.phasePackets ?? [];
		const priorIndex = phasePackets.findIndex(({ packetId }) => packetId === packet.packetId);
		if (priorIndex !== -1) {
			this.#steps[0] = { ...context, phasePackets: phasePackets.map((prior, index) => index === priorIndex ? packet : prior),
				checkpoint: this.#contextCheckpoint };
			this.#changed();
			return;
		}
		this.#steps[0] = { ...context, phasePackets: [...(context.phasePackets ?? []), packet], checkpoint: this.#contextCheckpoint };
		this.#changed();
	}

	setMemories(memories: MemoryChoice[]): void {
		const context = this.#steps[0];
		if (context?.kind !== "context") return;
		const { checkpoint: _staleCheckpoint, ...withoutCheckpoint } = context;
		if (this.#contextCheckpoint !== undefined) {
			this.#contextCheckpoint = { ...this.#contextCheckpoint, memoryReferences: memories.map(({ id, version }) => ({ id, version })) };
		}
		this.#steps[0] = { ...withoutCheckpoint, memories,
			...(this.#contextCheckpoint === undefined ? {} : { checkpoint: this.#contextCheckpoint }) };
		this.#changed();
	}

	setRetrieval(retrieval: RetrievalTrace): void {
		const context = this.#steps[0];
		if (context?.kind !== "context") return;
		this.#steps[0] = { ...context, retrieval };
		this.#changed();
	}

	model(usage: ModelUsage, parent?: number): number {
		if (parent !== undefined) {
			const id = this.#nextId++;
			this.#steps.push({ id, dependsOn: [parent], elapsedMs: 0, kind: "model", usage });
			this.#changed();
			return id;
		}
		const dependencies = this.#steps.filter((step) => step.id >= this.#lastModel).map(({ id }) => id);
		this.#lastModel = this.#nextId++;
		this.#steps.push({ id: this.#lastModel, dependsOn: dependencies, elapsedMs: 0, kind: "model", usage });
		this.#changed();
		return this.#lastModel;
	}

	startTool(name: string, args: unknown, parent?: number): (output: ToolOutput, elapsedMs: number) => void {
		const id = this.#nextId++;
		const dependsOn = [parent ?? this.#lastModel];
		const action = toolAction(name, args);
		this.#steps.push({ id, dependsOn, elapsedMs: 0, kind: "tool", action, observation: { kind: "pending" }, result: "running" });
		this.#changed();
		return (output, elapsedMs) => {
			const index = this.#steps.findIndex((step) => step.id === id);
			this.#steps[index] = {
				id, dependsOn, elapsedMs, kind: "tool", action, observation: toolObservation(output, action),
				result: output.isError ? "failed" : "completed",
			};
			this.#changed();
		};
	}

	planning(event: PlanEvent, dependsOn: number[], elapsedMs = 0): number {
		const id = this.#nextId++;
		this.#steps.push({ id, dependsOn, elapsedMs, ...event });
		this.#changed();
		return id;
	}

	containsCodingAction(revision: number, taskId: string, action: CodingActionName): boolean {
		return this.#steps.some((step) => step.kind === "coding_action" && step.revision === revision &&
			step.taskId === taskId && step.action === action);
	}

	children(parent: number): number[] {
		return this.#steps.filter(({ dependsOn }) => dependsOn.length === 1 && dependsOn[0] === parent).map(({ id }) => id);
	}

	finish(repository: RepoSnapshot | null, outcome: string, elapsedMs: number): TaskRun {
		this.#steps.sort((left, right) => left.id - right.id);
		this.#steps.push({ id: this.#nextId, dependsOn: this.#steps.map(({ id }) => id), elapsedMs, kind: "finish", outcome });
		this.#changed();
		return { repository, steps: this.#steps };
	}

	#changed(): void {
		this.#onChange?.(this.checkpoint());
	}

	#contextCheckpointOfLastPacket(): ContextCheckpoint | undefined {
		const context = this.#steps[0];
		if (context?.kind !== "context") return undefined;
		const packet = context.phasePackets?.at(-1) ?? context.packet;
		return context.checkpoint ?? (packet === undefined ? undefined : contextCheckpointOf(packet, context.memories));
	}
}

function contextCheckpointOf(
	packet: ContextPacketMetadata,
	memories: readonly MemoryChoice[],
	previous?: ContextCheckpoint,
): ContextCheckpoint {
	const blocks = packet.blocks.map(({ kind, format, sourceRef, sourceVersion, contentHash, priority, required, placement }): ContextBlockVersion => ({
		kind,
		...(format === undefined ? {} : { format }),
		...(sourceRef === undefined ? {} : { sourceRef }),
		...(sourceVersion === undefined ? {} : { sourceVersion }),
		contentHash,
		priority,
		required,
		placement,
	}));
	const unmatched = [...(previous?.blocks ?? [])];
	const unchangedBlocks: ContextBlockKind[] = [];
	const refreshedBlocks: ContextBlockKind[] = [];
	for (const block of blocks) {
		const index = unmatched.findIndex((prior) => prior.kind === block.kind && prior.format === block.format &&
			prior.sourceRef === block.sourceRef && prior.sourceVersion === block.sourceVersion && prior.contentHash === block.contentHash &&
			prior.priority === block.priority && prior.required === block.required && prior.placement === block.placement);
		if (index === -1) refreshedBlocks.push(block.kind);
		else {
			unchangedBlocks.push(block.kind);
			unmatched.splice(index, 1);
		}
	}
	const removedBlocks = unmatched.map(({ kind }) => kind);
	const reasons: ContextRefreshReport["reasons"] = [];
	if (previous !== undefined) {
		if (previous.profileVersion !== packet.profileVersion) reasons.push("profile_changed");
		if (previous.memoryIndexVersion !== packet.memoryIndexVersion) reasons.push("memory_index_changed");
		if (previous.workspaceRevision !== packet.workspaceRevision) reasons.push("workspace_changed");
		if (previous.phase !== packet.phase) reasons.push("phase_changed");
		if (previous.taskRevision !== packet.taskRevision) reasons.push("task_revision_changed");
	}
	const changed = refreshedBlocks.length > 0 || removedBlocks.length > 0;
	const refresh: ContextRefreshReport = {
		disposition: previous === undefined ? "cold" : changed || reasons.length > 0
			? unchangedBlocks.length > 0 ? "partial" : "miss" : "hit",
		reasons,
		unchangedBlocks: [...new Set(unchangedBlocks)],
		refreshedBlocks: [...new Set(refreshedBlocks)],
		removedBlocks: [...new Set(removedBlocks)],
	};
	return {
		packetId: packet.packetId,
		contextHash: packet.contextHash,
		phase: packet.phase,
		...(packet.profileVersion === undefined ? {} : { profileVersion: packet.profileVersion }),
		...(packet.memoryIndexVersion === undefined ? {} : { memoryIndexVersion: packet.memoryIndexVersion }),
		...(packet.workspaceRevision === undefined ? {} : { workspaceRevision: packet.workspaceRevision }),
		...(packet.taskRevision === undefined ? {} : { taskRevision: packet.taskRevision }),
		memoryReferences: memories.map(({ id, version }) => ({ id, version })),
		blocks,
		refresh,
	};
}

type CodingActionName = Extract<PlanEvent, { kind: "coding_action" }>["action"];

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
			if (actual.kind === "failed") {
				if (expected.kind !== "failed" || actual.reason !== expected.reason) divergences.push(step.id);
			} else if (actual.kind !== "returned" || expected.kind !== "returned" || actual.lines !== expected.lines ||
				actual.chars !== expected.chars || (expected.digest !== undefined && actual.digest !== expected.digest)) {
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
	if (name === CODING_TEST_REQUEST) return { name: "test-request" };
	if (name === CODING_TEST_STATUS) return { name: "test-status" };
	if (name === CALENDAR_REQUEST) return { name: "calendar-preview" };
	if (name === "calendar-write" || name === "daily-intelligence") return { name };
	// Tool args arrive from the model-facing IPC bridge and can be malformed.
	if (args !== null && typeof args === "object") {
		if (name === MEMORY_READ && "memoryId" in args && typeof args.memoryId === "string" &&
			"version" in args && typeof args.version === "number" && Number.isSafeInteger(args.version)) {
			return { name: "memory-read", memoryIdHash: createHash("sha256").update(args.memoryId).digest("hex"), version: args.version };
		}
		if (name === MEMORY_SEARCH && "query" in args && typeof args.query === "string") {
			return { name: "memory-search", queryLength: args.query.length, queryHash: createHash("sha256").update(args.query).digest("hex") };
		}
		if (name === CODING_PATCH_PREVIEW && "path" in args && typeof args.path === "string" &&
			"before" in args && (args.before === null || typeof args.before === "string") &&
			"after" in args && typeof args.after === "string") {
			return { name: "patch-preview", pathHash: createHash("sha256").update(args.path).digest("hex"),
				beforeLength: args.before?.length ?? 0, afterLength: args.after.length };
		}
		if (name === CODING_PATCH_APPLY && "patchId" in args && typeof args.patchId === "string") {
			return { name: "patch-apply", patchHash: createHash("sha256").update(args.patchId).digest("hex") };
		}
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
		const digest = createHash("sha256").update(output.text).digest("hex");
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
