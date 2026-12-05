// Verifies profile budgets and compression are applied to Context Packets.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createContextPacket } from "../src/context-packet.ts";
import { applyContextProfilePolicy } from "../src/context-profile-policy.ts";

test("compresses and allocates a Context Packet with the Profile budget", () => {
	const packet = createContextPacket({
		sessionId: "profile-context-test",
		phase: "execution",
		blocks: [
			{ kind: "system_policy", content: "安全规则。".repeat(20) },
			{ kind: "user_request", content: "修复缓存逻辑。" },
			{ kind: "task_state", content: "当前检查读取路径。" },
			{ kind: "memories", content: "历史项目记忆。".repeat(20) },
			{ kind: "evidence", format: "log", content: Array.from({ length: 30 }, (_, index) => `info 读取样本 ${index}`).join("\n") },
		],
	});
	const budgeted = applyContextProfilePolicy(packet, {
		context: { maxInputTokens: 20, maxOutputTokens: 5, safetyMargin: 5 },
	});

	assert.equal(budgeted.compression?.level, "hard");
	assert.equal(budgeted.budget?.availableTokens, 10);
	assert.ok(budgeted.budget?.omittedBlocks.some(({ kind }) => kind === "memories"));
	assert.equal(budgeted.budget?.overBudget, true);
	assert.ok(budgeted.blocks.some(({ kind }) => kind === "system_policy"));
});

test("leaves packets unchanged when the Profile does not configure an input budget", () => {
	const packet = createContextPacket({
		sessionId: "profile-context-default",
		phase: "planning",
		blocks: [{ kind: "system_policy", content: "保留现有上下文。" }],
	});

	assert.equal(applyContextProfilePolicy(packet, {}), packet);
});
