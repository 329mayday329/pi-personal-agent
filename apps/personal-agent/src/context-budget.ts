// Selects whole Context Packet blocks within a model input-token budget.

import { contextHashOf, type ContextBlockMetadata, type ContextPacket } from "./context-packet.ts";

export type ContextBudgetPolicy = {
	maxInputTokens: number;
	maxOutputTokens: number;
	safetyMarginTokens: number;
};

export class TokenBudgetManager {
	/** Keeps required blocks and the highest-priority optional blocks within the available input budget. */
	allocate(packet: ContextPacket, policy: ContextBudgetPolicy): ContextPacket {
		const availableTokens = Math.max(0, policy.maxInputTokens - policy.maxOutputTokens - policy.safetyMarginTokens);
		const ordered = packet.blocks.toSorted((left, right) => Number(right.required) - Number(left.required) || right.priority - left.priority);
		const included = new Set<string>();
		let usedTokens = 0;
		for (const block of ordered) {
			if (block.required || usedTokens + block.tokenEstimate <= availableTokens) {
				included.add(block.blockId);
				usedTokens += block.tokenEstimate;
			}
		}
		const blocks = packet.blocks.filter(({ blockId }) => included.has(blockId));
		const omittedBlocks: ContextBlockMetadata[] = packet.blocks
			.filter(({ blockId }) => !included.has(blockId))
			.map(({ content: _content, ...block }) => block);
		return {
			...packet,
			blocks,
			contextHash: contextHashOf({ ...packet, blocks }),
			totalTokenEstimate: usedTokens,
			budget: {
				...policy,
				availableTokens,
				usedTokens,
				overBudget: usedTokens > availableTokens,
				omittedBlocks,
			},
		};
	}
}
