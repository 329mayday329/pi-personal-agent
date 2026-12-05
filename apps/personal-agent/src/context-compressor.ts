// Applies deterministic, metadata-tracked compression to explicitly classified context blocks.

import { createHash } from "node:crypto";
import { ContextCache, type ContextCompressionLevel } from "./context-cache.ts";
import { contextHashOf, estimateContextTokens, type ContextBlock, type ContextBlockKind, type ContextBlockMetadata, type ContextCompressionReport, type ContextPacket } from "./context-packet.ts";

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
	readonly #cache = new ContextCache();

	compress(packet: ContextPacket, policy: ContextCompressionPolicy): ContextPacket {
		const availableTokens = Math.max(0, policy.availableTokens);
		const usageRatio = availableTokens === 0 ? Number(packet.totalTokenEstimate > 0) : packet.totalTokenEstimate / availableTokens;
		const level = usageRatio >= policy.hardThreshold ? "hard" : usageRatio >= policy.softThreshold ? "soft" : "none";
		if (level === "none") {
			return { ...packet, compression: compressionReport(level, 0, 0, availableTokens, usageRatio, packet.totalTokenEstimate,
				packet.totalTokenEstimate, [], []) };
		}

		const blocks: ContextBlock[] = [];
		const removedBlocks: ContextBlockMetadata[] = [];
		const changedBlocks: ContextCompressionReport["changedBlocks"] = [];
		let cacheHits = 0;
		let cacheMisses = 0;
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
			if (!isCompressibleBlock(block)) {
				blocks.push(block);
				continue;
			}
			const cached = this.#cache.get(block, level);
			const transformed = cached.kind === "hit" ? cached.value : compressBlockValue(block, level);
			if (cached.kind === "hit") cacheHits++;
			else {
				cacheMisses++;
				this.#cache.set(block, level, transformed);
			}
			if (transformed.contentHash === block.contentHash) {
				blocks.push(block);
				continue;
			}
			blocks.push({ ...block, content: transformed.content, contentHash: transformed.contentHash,
				tokenEstimate: transformed.tokenEstimate });
			changedBlocks.push({
				blockId: block.blockId,
				originalHash: block.contentHash,
				compressedHash: transformed.contentHash,
				removedLines: transformed.removedLines,
			});
		}
		const outputTokens = blocks.reduce((total, block) => total + block.tokenEstimate, 0);
		return {
			...packet,
			blocks,
			contextHash: contextHashOf({ ...packet, blocks }),
			totalTokenEstimate: outputTokens,
			compression: compressionReport(level, cacheHits, cacheMisses, availableTokens, usageRatio, packet.totalTokenEstimate,
				outputTokens, removedBlocks, changedBlocks),
		};
	}
}

function blockKey(block: ContextBlock): string {
	return `${block.kind}\u0000${block.format ?? ""}\u0000${block.sourceRef ?? ""}\u0000${block.sourceVersion ?? ""}\u0000${block.contentHash}`;
}

function isCompressibleBlock(block: ContextBlock): block is CompressibleContextBlock {
	return block.kind !== "system_policy" && block.kind !== "user_request" && block.kind !== "task_state" &&
		(block.format === "log" || block.format === "search-results" || block.format === "tool-results");
}

type CompressibleContextBlock = ContextBlock & {
	kind: Exclude<ContextBlockKind, "system_policy" | "user_request" | "task_state">;
	format: "log" | "search-results" | "tool-results";
};

function compressionReport(
	level: ContextCompressionReport["level"],
	cacheHits: number,
	cacheMisses: number,
	availableTokens: number,
	usageRatio: number,
	inputTokens: number,
	outputTokens: number,
	removedBlocks: ContextBlockMetadata[],
	changedBlocks: ContextCompressionReport["changedBlocks"],
): ContextCompressionReport {
	return { level, cacheHits, cacheMisses, availableTokens, usageRatio, inputTokens, outputTokens, removedBlocks, changedBlocks };
}

function blockMetadata(block: ContextBlock): ContextBlockMetadata {
	const { content: _content, ...metadata } = block;
	return metadata;
}

function compressBlockValue(block: CompressibleContextBlock, level: ContextCompressionLevel) {
	const content = compressBlock(block, level);
	const contentHash = content === block.content ? block.contentHash : createHash("sha256").update(content).digest("hex");
	return {
		content,
		contentHash,
		tokenEstimate: content === block.content ? block.tokenEstimate : estimateContextTokens(content),
		removedLines: block.content.split("\n").length - content.split("\n").length,
	};
}

function compressBlock(block: CompressibleContextBlock, level: ContextCompressionLevel): string {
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
