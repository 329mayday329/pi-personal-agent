// Builds structured, traceable context blocks for one agent phase.

import { createHash, randomUUID } from "node:crypto";

export type ContextPhase = "planning" | "execution" | "testing" | "review" | "final";
export type ContextBlockKind =
	| "system_policy"
	| "user_request"
	| "harness_profile"
	| "task_state"
	| "skills"
	| "memories"
	| "evidence"
	| "conversation";
export type ContextBlockFormat = "text" | "code" | "log" | "search-results" | "tool-results" | "structured";
export type ContextBlockPlacement = "system" | "request" | "metadata";
export type ContextBlockInput = {
	kind: ContextBlockKind;
	content: string;
	format?: ContextBlockFormat;
	sourceRef?: string;
	sourceVersion?: string;
	priority?: number;
	required?: boolean;
	placement?: ContextBlockPlacement;
};
export type ContextBlock = ContextBlockInput & {
	blockId: string;
	priority: number;
	required: boolean;
	placement: ContextBlockPlacement;
	tokenEstimate: number;
	contentHash: string;
};
export type ContextBlockMetadata = Omit<ContextBlock, "content">;
export type ContextBudgetReport = {
	maxInputTokens: number;
	maxOutputTokens: number;
	safetyMarginTokens: number;
	availableTokens: number;
	usedTokens: number;
	overBudget: boolean;
	omittedBlocks: ContextBlockMetadata[];
};
export type ContextCompressionReport = {
	level: "none" | "soft" | "hard";
	cacheHits: number;
	cacheMisses: number;
	availableTokens: number;
	usageRatio: number;
	inputTokens: number;
	outputTokens: number;
	removedBlocks: ContextBlockMetadata[];
	changedBlocks: { blockId: string; originalHash: string; compressedHash: string; removedLines: number }[];
};
export type ContextPacket = {
	packetId: string;
	parentPacketId?: string;
	runId?: string;
	sessionId: string;
	phase: ContextPhase;
	profileVersion?: string;
	memoryIndexVersion?: number;
	workspaceRevision?: string;
	taskRevision?: number;
	model?: string;
	contextHash: string;
	totalTokenEstimate: number;
	blocks: ContextBlock[];
	budget?: ContextBudgetReport;
	compression?: ContextCompressionReport;
};
export type ContextPacketMetadata = Omit<ContextPacket, "blocks"> & { blocks: ContextBlockMetadata[] };

const BLOCK_PRIORITY: Record<ContextBlockKind, number> = {
	system_policy: 100,
	user_request: 95,
	harness_profile: 90,
	task_state: 85,
	skills: 75,
	memories: 70,
	evidence: 60,
	conversation: 30,
};
const REQUIRED_BLOCKS = new Set<ContextBlockKind>(["system_policy", "user_request", "task_state"]);
const BLOCK_PLACEMENT: Record<ContextBlockKind, ContextBlockPlacement> = {
	system_policy: "system",
	user_request: "request",
	harness_profile: "system",
	task_state: "request",
	skills: "system",
	memories: "system",
	evidence: "request",
	conversation: "system",
};
const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Estimates context tokens with the project's conservative CJK-aware character heuristic. */
export function estimateContextTokens(content: string): number {
	let cjkCharacters = 0;
	let otherCharacters = 0;
	for (const character of content) {
		if (CJK_CHARACTER.test(character)) cjkCharacters++;
		else otherCharacters++;
	}
	return Math.ceil(cjkCharacters + otherCharacters / 4);
}

/** Creates a packet whose blocks carry provenance, priority, and token estimates. */
export function createContextPacket(input: {
	runId?: string;
	sessionId: string;
	phase: ContextPhase;
	profileVersion?: string;
	memoryIndexVersion?: number;
	workspaceRevision?: string;
	taskRevision?: number;
	model?: string;
	blocks: ContextBlockInput[];
}): ContextPacket {
	const packetId = randomUUID();
	const blocks = input.blocks.map((block, index): ContextBlock => ({
		...block,
		blockId: `${packetId}:${block.kind}:${index}`,
		priority: block.priority ?? BLOCK_PRIORITY[block.kind],
		required: REQUIRED_BLOCKS.has(block.kind) || (block.required ?? false),
		placement: block.placement ?? BLOCK_PLACEMENT[block.kind],
		tokenEstimate: estimateContextTokens(block.content),
		contentHash: createHash("sha256").update(block.content).digest("hex"),
	}));
	const packet = {
		packetId,
		...(input.runId === undefined ? {} : { runId: input.runId }),
		sessionId: input.sessionId,
		phase: input.phase,
		...(input.profileVersion === undefined ? {} : { profileVersion: input.profileVersion }),
		...(input.memoryIndexVersion === undefined ? {} : { memoryIndexVersion: input.memoryIndexVersion }),
		...(input.workspaceRevision === undefined ? {} : { workspaceRevision: input.workspaceRevision }),
		...(input.taskRevision === undefined ? {} : { taskRevision: input.taskRevision }),
		...(input.model === undefined ? {} : { model: input.model }),
		totalTokenEstimate: blocks.reduce((total, block) => total + block.tokenEstimate, 0),
		blocks,
	};
	return { ...packet, contextHash: contextHashOf(packet) };
}

/** Derives a phase packet by reusing selected base blocks and adding phase-specific blocks. */
export function deriveContextPacket(base: ContextPacket, input: {
	phase: ContextPhase;
	baseBlockKinds: readonly ContextBlockKind[];
	memoryIndexVersion?: number;
	workspaceRevision?: string;
	taskRevision?: number;
	blocks: ContextBlockInput[];
}): ContextPacket {
	const packetId = randomUUID();
	const blocks = [
		...base.blocks.filter(({ kind }) => input.baseBlockKinds.includes(kind)),
		...input.blocks.map((block, index): ContextBlock => ({
			...block,
			blockId: `${packetId}:${block.kind}:${index}`,
			priority: block.priority ?? BLOCK_PRIORITY[block.kind],
			required: REQUIRED_BLOCKS.has(block.kind) || (block.required ?? false),
			placement: block.placement ?? BLOCK_PLACEMENT[block.kind],
			tokenEstimate: estimateContextTokens(block.content),
			contentHash: createHash("sha256").update(block.content).digest("hex"),
		})),
	];
	const taskRevision = input.taskRevision ?? base.taskRevision;
	const packet = {
		packetId,
		parentPacketId: base.packetId,
		...(base.runId === undefined ? {} : { runId: base.runId }),
		sessionId: base.sessionId,
		phase: input.phase,
		...(base.profileVersion === undefined ? {} : { profileVersion: base.profileVersion }),
		...((input.memoryIndexVersion ?? base.memoryIndexVersion) === undefined ? {} : {
			memoryIndexVersion: input.memoryIndexVersion ?? base.memoryIndexVersion,
		}),
		...((input.workspaceRevision ?? base.workspaceRevision) === undefined ? {} : {
			workspaceRevision: input.workspaceRevision ?? base.workspaceRevision,
		}),
		...(taskRevision === undefined ? {} : { taskRevision }),
		...(base.model === undefined ? {} : { model: base.model }),
		totalTokenEstimate: blocks.reduce((total, block) => total + block.tokenEstimate, 0),
		blocks,
	};
	return { ...packet, contextHash: contextHashOf(packet) };
}

/** Hashes context content and its versioned sources without retaining block contents. */
export function contextHashOf(packet: Pick<ContextPacket,
	"phase" | "profileVersion" | "memoryIndexVersion" | "workspaceRevision" | "taskRevision" | "blocks">): string {
	const hash = createHash("sha256");
	for (const value of [packet.phase, packet.profileVersion ?? "", packet.memoryIndexVersion?.toString() ?? "",
		packet.workspaceRevision ?? "", packet.taskRevision?.toString() ?? ""]) {
		hash.update(`${value.length}:${value}`);
	}
	for (const block of packet.blocks) {
		for (const value of [block.kind, block.format ?? "", block.sourceRef ?? "", block.sourceVersion ?? "", block.contentHash,
			block.priority.toString(), block.required ? "1" : "0", block.placement]) {
			hash.update(`${value.length}:${value}`);
		}
	}
	return hash.digest("hex");
}

/** Renders the blocks selected for the model system context in priority order. */
export function renderContextPacket(packet: ContextPacket): string | undefined {
	const context = packet.blocks.filter(({ placement }) => placement === "system")
		.toSorted((left, right) => right.priority - left.priority)
		.map(({ content }) => content)
		.filter((content) => content !== "")
		.join("\n");
	return context === "" ? undefined : context;
}

/** Renders the request-side blocks selected for the model user message. */
export function renderContextRequest(packet: ContextPacket): string | undefined {
	const request = packet.blocks.filter(({ placement }) => placement === "request")
		.toSorted((left, right) => right.priority - left.priority)
		.map(({ content }) => content)
		.filter((content) => content !== "")
		.join("\n\n");
	return request === "" ? undefined : request;
}

/** Removes block contents while retaining enough metadata to explain context selection. */
export function contextPacketMetadata(packet: ContextPacket): ContextPacketMetadata {
	return {
		...packet,
		blocks: packet.blocks.map(({ content: _content, ...block }) => block),
		...(packet.budget === undefined ? {} : {
			budget: { ...packet.budget, omittedBlocks: packet.budget.omittedBlocks.map((block) => ({ ...block })) },
		}),
		...(packet.compression === undefined ? {} : {
			compression: {
				...packet.compression,
				removedBlocks: packet.compression.removedBlocks.map((block) => ({ ...block })),
				changedBlocks: packet.compression.changedBlocks.map((block) => ({ ...block })),
			},
		}),
	};
}

/** Hashes source references before they are stored in trajectory metadata. */
export function sourceReferenceHash(references: readonly string[]): string | undefined {
	if (references.length === 0) return undefined;
	const source = references.map((reference) => `${reference.length}:${reference}`).join("");
	return createHash("sha256").update(source).digest("hex");
}
