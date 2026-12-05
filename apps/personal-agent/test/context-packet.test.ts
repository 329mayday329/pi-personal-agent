// Verifies structured context metadata, rendering, and trajectory redaction.

import assert from "node:assert/strict";
import { test } from "node:test";
import { contextPacketMetadata, createContextPacket, renderContextPacket } from "../src/context-packet.ts";
import { RunTrace } from "../src/run-trace.ts";

test("renders only selected blocks in priority order and records redacted metadata", () => {
	const packet = createContextPacket({
		runId: "run-1",
		sessionId: "session-1",
		phase: "planning",
		profileVersion: "profile-2",
		taskRevision: 3,
		blocks: [
			{ kind: "memories", content: "saved preference" },
			{ kind: "system_policy", content: "system policy" },
			{ kind: "user_request", content: "private request", placement: "request" },
			{ kind: "evidence", content: "private source", placement: "request" },
			{ kind: "harness_profile", content: "profile policy" },
		],
	});

	assert.equal(renderContextPacket(packet), "system policy\nprofile policy\nsaved preference");
	assert.ok(packet.totalTokenEstimate > 0);
	assert.equal(packet.blocks.find(({ kind }) => kind === "system_policy")?.required, true);
	assert.equal(packet.blocks.find(({ kind }) => kind === "user_request")?.required, true);
	assert.equal(packet.blocks.find(({ kind }) => kind === "memories")?.required, false);
	assert.equal(packet.blocks.every(({ contentHash }) => contentHash.length === 64), true);

	const metadata = contextPacketMetadata(packet);
	assert.equal(metadata.blocks.some((block) => "content" in block), false);
	const trace = new RunTrace([], []);
	trace.setContextPacket(metadata);
	const run = trace.finish(null, "completed", 10);
	assert.equal(run.steps[0]?.kind, "context");
	if (run.steps[0]?.kind !== "context") assert.fail();
	assert.deepEqual(run.steps[0].packet, metadata);
	assert.doesNotMatch(JSON.stringify(run), /private request|private source/);
});

test("keeps the user request out of the rendered system context", () => {
	const packet = createContextPacket({
		sessionId: "session-2",
		phase: "execution",
		blocks: [{ kind: "user_request", content: "hello", placement: "request" }],
	});
	assert.equal(renderContextPacket(packet), undefined);
});
