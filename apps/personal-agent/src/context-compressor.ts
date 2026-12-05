// Applies deterministic, metadata-tracked compression to explicitly classified context blocks.

import { createHash } from "node:crypto";
import { contextHashOf, estimateContextTokens, type ContextBlock, type ContextBlockMetadata, type ContextCompressionReport, type ContextPacket } from "./context-packet.ts";

export type ContextCompressionPolicy = {
	availableTokens: number;
	softThreshold: number;
	hardThreshold: number;
};

const ERROR_SIGNAL = /\b(error|fatal|exception|fail(?:ed|ure)?|warn(?:ing)?)\b|错误|失败|异常|警告|^\s*at\s/iu;
const LOW_VALUE_LOG = /\b(debug|trace|info)\b|调试|信息/iu;
const MAX_HARD_LOG_TAIL_LINES = 20;
const MAX_HARD_SEARCH_LINES = 30;

/** Compresses duplicate results and classified logs when packet usage crosses its Profile threshold. */
export class ContextCompressor {
	compress(packet: ContextPacket, policy: ContextCompressionPolicy): ContextPacket {
		const availableTokens = Math.max(0, policy.availableTokens);
		const usageRatio = availableTokens === 0 ? Number(packet.totalTokenEstimate > 0) : packet.totalTokenEstimate / availableTokens;
		const level = usageRatio >= policy.hardThreshold ? "hard" : usageRatio >= policy.softThreshold ? "soft" : "none";
		if (level === "none") {
			return { ...packet, compression: compressionReport(level, availableTokens, usageRatio, packet.totalTokenEstimate,
				packet.totalTokenEstimate, [], []) };
		}

		const blocks: ContextBlock[] = [];
		const removedBlocks: ContextBlockMetadata[] = [];
		const changedBlocks: ContextCompressionReport["changedBlocks"] = [];
		const requiredKeys = new Set(packet.blocks.filter(({ required }) => required).map(blockKey));
		const preferredBlock = new Map<string, ContextBlock>();
		for (const block of packet.blocks) {
			if (block.required) continue;
			const key = blockKey(block);
			const current = preferredBlock.get(key);
			if (current === undefined || block.priority > current.priority) preferredBlock.set(key, block);
		}
		for (const block of packet.blocks) {
			const key = blockKey(block);
			if (!block.required && (requiredKeys.has(key) || preferredBlock.get(key) !== block)) {
				removedBlocks.push(blockMetadata(block));
				continue;
			}
			const content = compressBlock(block, level);
			if (content === block.content) {
				blocks.push(block);
				continue;
			}
			const contentHash = createHash("sha256").update(content).digest("hex");
			const tokenEstimate = estimateContextTokens(content);
			blocks.push({ ...block, content, contentHash, tokenEstimate });
			changedBlocks.push({
				blockId: block.blockId,
				originalHash: block.contentHash,
				compressedHash: contentHash,
				removedLines: block.content.split("\n").length - content.split("\n").length,
			});
		}
		const outputTokens = blocks.reduce((total, block) => total + block.tokenEstimate, 0);
		return {
			...packet,
			blocks,
			contextHash: contextHashOf({ ...packet, blocks }),
			totalTokenEstimate: outputTokens,
			compression: compressionReport(level, availableTokens, usageRatio, packet.totalTokenEstimate,
				outputTokens, removedBlocks, changedBlocks),
		};
	}
}

function blockKey(block: ContextBlock): string {
	return `${block.kind}\u0000${block.format ?? ""}\u0000${block.sourceRef ?? ""}\u0000${block.sourceVersion ?? ""}\u0000${block.contentHash}`;
}

function compressionReport(
	level: ContextCompressionReport["level"],
	availableTokens: number,
	usageRatio: number,
	inputTokens: number,
	outputTokens: number,
	removedBlocks: ContextBlockMetadata[],
	changedBlocks: ContextCompressionReport["changedBlocks"],
): ContextCompressionReport {
	return { level, availableTokens, usageRatio, inputTokens, outputTokens, removedBlocks, changedBlocks };
}

function blockMetadata(block: ContextBlock): ContextBlockMetadata {
	const { content: _content, ...metadata } = block;
	return metadata;
}

function compressBlock(block: ContextBlock, level: "soft" | "hard"): string {
	if (block.kind === "system_policy" || block.kind === "user_request" || block.kind === "task_state") return block.content;
	if (block.format !== "log" && block.format !== "search-results" && block.format !== "tool-results") return block.content;
	const lines = [...new Set(block.content.split(/\r?\n/u))];
	if (block.format === "log") return compressLog(lines, level);
	if (block.format === "search-results" && level === "hard") return lines.slice(0, MAX_HARD_SEARCH_LINES).join("\n");
	return lines.join("\n");
}

function compressLog(lines: string[], level: "soft" | "hard"): string {
	const useful = lines.filter((line) => !LOW_VALUE_LOG.test(line) || ERROR_SIGNAL.test(line));
	if (level === "soft") return (useful.length === 0 ? lines.slice(-MAX_HARD_LOG_TAIL_LINES) : useful).join("\n");
	const keep = new Set<number>();
	for (let index = 0; index < lines.length; index++) {
		if (ERROR_SIGNAL.test(lines[index]!)) keep.add(index);
	}
	for (let index = Math.max(0, lines.length - MAX_HARD_LOG_TAIL_LINES); index < lines.length; index++) keep.add(index);
	const selected = lines.filter((_, index) => keep.has(index));
	return (selected.length === 0 ? useful : selected).join("\n");
}
