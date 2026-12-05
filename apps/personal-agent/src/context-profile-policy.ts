// Applies Harness Profile compression and token-budget rules to Context Packets.

import { ContextCompressor, type ContextCompressionPolicy } from "./context-compressor.ts";
import { TokenBudgetManager, type ContextBudgetPolicy } from "./context-budget.ts";
import type { ContextPacket } from "./context-packet.ts";
import type { HarnessProfileConfig } from "./harness-profile.ts";

const TOKEN_BUDGET_MANAGER = new TokenBudgetManager();
const CONTEXT_COMPRESSOR = new ContextCompressor();

/** Applies the configured compression and budget in the same order used by live turns. */
export function applyContextProfilePolicy(packet: ContextPacket, config: HarnessProfileConfig): ContextPacket {
	const budget = contextBudgetPolicyForProfile(config);
	if (budget === undefined) return packet;
	const compression = contextCompressionPolicyForProfile(config);
	const compressed = compression === undefined ? packet : CONTEXT_COMPRESSOR.compress(packet, compression);
	return TOKEN_BUDGET_MANAGER.allocate(compressed, budget);
}

/** Resolves the model input budget configured by a Harness Profile. */
export function contextBudgetPolicyForProfile(config: HarnessProfileConfig): ContextBudgetPolicy | undefined {
	const context = config.context;
	if (context?.maxInputTokens === undefined) return undefined;
	return {
		maxInputTokens: context.maxInputTokens,
		maxOutputTokens: context.maxOutputTokens ?? 0,
		safetyMarginTokens: context.safetyMargin ?? 2_000,
	};
}

/** Resolves compression thresholds against the Profile's available input budget. */
export function contextCompressionPolicyForProfile(config: HarnessProfileConfig): ContextCompressionPolicy | undefined {
	const budget = contextBudgetPolicyForProfile(config);
	if (budget === undefined) return undefined;
	return {
		availableTokens: Math.max(0, budget.maxInputTokens - budget.maxOutputTokens - budget.safetyMarginTokens),
		softThreshold: config.context?.compressionSoftThreshold ?? 0.7,
		hardThreshold: config.context?.compressionHardThreshold ?? 0.85,
	};
}
