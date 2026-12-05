// Verifies priority-based whole-block selection and required-block handling.

import assert from "node:assert/strict";
import { test } from "node:test";
import { TokenBudgetManager } from "../src/context-budget.ts";
import { contextPacketMetadata, createContextPacket, renderContextPacket, renderContextRequest } from "../src/context-packet.ts";

test("keeps required blocks and spends the remaining input budget by priority", () => {
	const packet = createContextPacket({
		sessionId: "session-budget",
		phase: "execution",
		blocks: [
			{ kind: "system_policy", content: "s" },
			{ kind: "user_request", content: "u" },
			{ kind: "harness_profile", content: "p" },
			{ kind: "task_state", content: "t" },
			{ kind: "memories", content: "m" },
			{ kind: "evidence", content: "e" },
			{ kind: "conversation", content: "c" },
		],
	});
	const budgeted = new TokenBudgetManager().allocate(packet, {
		maxInputTokens: 5, maxOutputTokens: 0, safetyMarginTokens: 0,
	});

	assert.equal(budgeted.totalTokenEstimate, 5);
	assert.notEqual(budgeted.contextHash, packet.contextHash);
	assert.equal(budgeted.budget?.overBudget, false);
	assert.deepEqual(budgeted.budget?.omittedBlocks.map(({ kind }) => kind), ["evidence", "conversation"]);
	assert.equal(renderContextPacket(budgeted), "s\np\nm");
	assert.equal(renderContextRequest(budgeted), "u\n\nt");
	assert.equal(contextPacketMetadata(budgeted).budget?.omittedBlocks.some((block) => "content" in block), false);
});

test("keeps required blocks and reports when they exceed the available input budget", () => {
	const packet = createContextPacket({
		sessionId: "session-over-budget",
		phase: "planning",
		blocks: [
			{ kind: "system_policy", content: "s" },
			{ kind: "user_request", content: "u" },
			{ kind: "task_state", content: "t" },
			{ kind: "memories", content: "m" },
		],
	});
	const budgeted = new TokenBudgetManager().allocate(packet, {
		maxInputTokens: 2, maxOutputTokens: 0, safetyMarginTokens: 2,
	});

	assert.equal(budgeted.budget?.availableTokens, 0);
	assert.equal(budgeted.budget?.usedTokens, 3);
	assert.equal(budgeted.budget?.overBudget, true);
	assert.deepEqual(budgeted.blocks.map(({ kind }) => kind), ["system_policy", "user_request", "task_state"]);
	assert.equal(renderContextRequest(budgeted), "u\n\nt");
});
