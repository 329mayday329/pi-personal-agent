// Reuses compressed block values while their source ContextBlocks stay in use.

import type { ContextBlock } from "./context-packet.ts";

export type ContextCompressionLevel = "soft" | "hard";
export type CachedContextBlock = { content: string; contentHash: string; tokenEstimate: number; removedLines: number };
export type ContextCacheLookup = { kind: "hit"; value: CachedContextBlock } | { kind: "miss" };

/** Caches transformed block values without retaining ContextBlocks after their run ends. */
export class ContextCache {
	readonly #blocks = new WeakMap<ContextBlock, Map<ContextCompressionLevel, CachedContextBlock>>();

	get(block: ContextBlock, level: ContextCompressionLevel): ContextCacheLookup {
		const value = this.#blocks.get(block)?.get(level);
		return value === undefined ? { kind: "miss" } : { kind: "hit", value };
	}

	set(block: ContextBlock, level: ContextCompressionLevel, value: CachedContextBlock): void {
		let levels = this.#blocks.get(block);
		if (levels === undefined) {
			levels = new Map();
			this.#blocks.set(block, levels);
		}
		levels.set(level, value);
	}
}
