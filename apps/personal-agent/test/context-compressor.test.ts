// Verifies threshold-driven, deterministic compression and preserves important log evidence.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ContextCompressor } from "../src/context-compressor.ts";
import { contextPacketMetadata, createContextPacket } from "../src/context-packet.ts";

const compressor = new ContextCompressor();

test("does not compress packets below the soft threshold", () => {
	const packet = createContextPacket({
		sessionId: "session-compression-low",
		phase: "execution",
		blocks: [{ kind: "evidence", format: "log", content: "INFO startup\nERROR unavailable" }],
	});
	const result = compressor.compress(packet, {
		availableTokens: packet.totalTokenEstimate * 2,
		softThreshold: 0.7,
		hardThreshold: 0.85,
	});

	assert.equal(result.blocks[0]?.content, packet.blocks[0]?.content);
	assert.equal(result.compression?.level, "none");
	assert.deepEqual(result.compression?.changedBlocks, []);
});

test("soft compression deduplicates results and removes low-value log lines", () => {
	const repeatedLog = Array.from({ length: 120 }, (_, index) => `INFO heartbeat ${index}`).join("\n") +
		"\nERROR database unavailable\nWARN retry scheduled";
	const packet = createContextPacket({
		sessionId: "session-compression-soft",
		phase: "execution",
		blocks: [
			{ kind: "evidence", format: "log", content: repeatedLog },
			{ kind: "evidence", format: "search-results", content: "src/A.java\nsrc/B.java\nsrc/A.java" },
			{ kind: "memories", content: "same memory", sourceRef: "memory-1", sourceVersion: "1" },
			{ kind: "memories", content: "same memory", sourceRef: "memory-1", sourceVersion: "1" },
		],
	});
	const result = compressor.compress(packet, {
		availableTokens: Math.ceil(packet.totalTokenEstimate / 0.75),
		softThreshold: 0.7,
		hardThreshold: 0.85,
	});
	const log = result.blocks.find(({ kind, format }) => kind === "evidence" && format === "log")?.content ?? "";

	assert.equal(result.compression?.level, "soft");
	assert.notEqual(result.contextHash, packet.contextHash);
	assert.match(log, /ERROR database unavailable/);
	assert.match(log, /WARN retry scheduled/);
	assert.doesNotMatch(log, /INFO heartbeat/);
	assert.equal(result.blocks.filter(({ kind }) => kind === "memories").length, 1);
	assert.equal(result.blocks.find(({ format }) => format === "search-results")?.content, "src/A.java\nsrc/B.java");
	assert.ok((result.compression?.outputTokens ?? 0) < packet.totalTokenEstimate);
	const metadata = contextPacketMetadata(result);
	assert.equal(metadata.compression?.removedBlocks.some((block) => "content" in block), false);
	assert.equal(metadata.compression?.changedBlocks.some((block) => "content" in block), false);
});

test("hard compression retains error lines and recent log tail while limiting search results", () => {
	const logs = Array.from({ length: 60 }, (_, index) => index === 4
		? "ERROR connection refused" : `INFO event ${index}`);
	const results = Array.from({ length: 45 }, (_, index) => `src/File${index}.java`).join("\n");
	const packet = createContextPacket({
		sessionId: "session-compression-hard",
		phase: "review",
		blocks: [
			{ kind: "task_state", format: "log", content: "INFO required state\nERROR required error" },
			{ kind: "evidence", format: "log", content: logs.join("\n") },
			{ kind: "evidence", format: "search-results", content: results },
		],
	});
	const result = compressor.compress(packet, {
		availableTokens: Math.ceil(packet.totalTokenEstimate / 0.95),
		softThreshold: 0.7,
		hardThreshold: 0.85,
	});
	const log = result.blocks.find(({ kind, format }) => kind === "evidence" && format === "log")?.content ?? "";

	assert.equal(result.compression?.level, "hard");
	assert.match(log, /ERROR connection refused/);
	assert.match(log, /INFO event 59/);
	assert.doesNotMatch(log, /INFO event 1\n/u);
	assert.equal(result.blocks.find(({ kind }) => kind === "task_state")?.content, "INFO required state\nERROR required error");
	assert.equal(result.blocks.find(({ format }) => format === "search-results")?.content.split("\n").length, 30);
});
