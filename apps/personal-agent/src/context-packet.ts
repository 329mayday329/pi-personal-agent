// Builds structured, traceable context blocks for one agent phase.

import { createHash, randomUUID } from "node:crypto";

export type ContextPhase = "planning" | "execution" | "review" | "final";
export type ContextBlockKind =
	| "system_policy"
	| "user_request"
	| "harness_profile"
	| "task_state"
	| "memories"
	| "evidence"
	| "conversation";
export type ContextBlockInput = {
	kind: ContextBlockKind;
	content: string;
	sourceRef?: string;
	sourceVersion?: string;
	priority?: number;
	required?: boolean;
	rendered?: boolean;
};
export type ContextBlock = ContextBlockInput & {
	blockId: string;
	priority: number;
	required: boolean;
	rendered: boolean;
	tokenEstimate: number;
	contentHash: string;
};
export type ContextPacket = {
	packetId: string;
	runId?: string;
	sessionId: string;
	phase: ContextPhase;
	profileVersion?: string;
	taskRevision?: number;
	model?: string;
	totalTokenEstimate: number;
	blocks: ContextBlock[];
};
export type ContextPacketMetadata = Omit<ContextPacket, "blocks"> & {
	blocks: Omit<ContextBlock, "content">[];
};

const BLOCK_PRIORITY: Record<ContextBlockKind, number> = {
	system_policy: 100,
	user_request: 95,
	harness_profile: 90,
	task_state: 85,
	memories: 70,
	evidence: 60,
	conversation: 30,
};
const REQUIRED_BLOCKS = new Set<ContextBlockKind>(["system_policy", "user_request", "task_state"]);
const RENDERED_BLOCKS = new Set<ContextBlockKind>(["system_policy", "harness_profile", "task_state", "memories", "conversation"]);
const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Creates a packet whose blocks carry provenance, priority, and token estimates. */
export function createContextPacket(input: {
	runId?: string;
	sessionId: string;
	phase: ContextPhase;
	profileVersion?: string;
	taskRevision?: number;
	model?: string;
	blocks: ContextBlockInput[];
}): ContextPacket {
	const packetId = randomUUID();
	const blocks = input.blocks.map((block, index): ContextBlock => ({
		...block,
		blockId: `${packetId}:${block.kind}:${index}`,
		priority: block.priority ?? BLOCK_PRIORITY[block.kind],
		required: block.required ?? REQUIRED_BLOCKS.has(block.kind),
		rendered: block.rendered ?? RENDERED_BLOCKS.has(block.kind),
		tokenEstimate: estimateTokens(block.content),
		contentHash: createHash("sha256").update(block.content).digest("hex"),
	}));
	return {
		packetId,
		...(input.runId === undefined ? {} : { runId: input.runId }),
		sessionId: input.sessionId,
		phase: input.phase,
		...(input.profileVersion === undefined ? {} : { profileVersion: input.profileVersion }),
		...(input.taskRevision === undefined ? {} : { taskRevision: input.taskRevision }),
		...(input.model === undefined ? {} : { model: input.model }),
		totalTokenEstimate: blocks.reduce((total, block) => total + block.tokenEstimate, 0),
		blocks,
	};
}

/** Renders the blocks selected for the model system context in priority order. */
export function renderContextPacket(packet: ContextPacket): string | undefined {
	const context = packet.blocks.filter(({ rendered }) => rendered)
		.toSorted((left, right) => right.priority - left.priority)
		.map(({ content }) => content)
		.filter((content) => content !== "")
		.join("\n");
	return context === "" ? undefined : context;
}

/** Removes block contents while retaining enough metadata to explain context selection. */
export function contextPacketMetadata(packet: ContextPacket): ContextPacketMetadata {
	return {
		...packet,
		blocks: packet.blocks.map(({ content: _content, ...block }) => block),
	};
}

/** Hashes source references before they are stored in trajectory metadata. */
export function sourceReferenceHash(references: readonly string[]): string | undefined {
	if (references.length === 0) return undefined;
	const source = references.map((reference) => `${reference.length}:${reference}`).join("");
	return createHash("sha256").update(source).digest("hex");
}

function estimateTokens(content: string): number {
	let cjkCharacters = 0;
	let otherCharacters = 0;
	for (const character of content) {
		if (CJK_CHARACTER.test(character)) cjkCharacters++;
		else otherCharacters++;
	}
	return Math.ceil(cjkCharacters + otherCharacters / 4);
}
