// Verifies structured context metadata, rendering, and trajectory redaction.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	contextPacketMetadata, createContextPacket, deriveContextPacket, renderContextPacket, renderContextRequest,
} from "../src/context-packet.ts";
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
			{ kind: "skills", content: "approved skill" },
			{ kind: "system_policy", content: "system policy" },
			{ kind: "user_request", content: "private request", placement: "request" },
			{ kind: "evidence", content: "private source", placement: "request" },
			{ kind: "harness_profile", content: "profile policy" },
		],
	});

	assert.equal(renderContextPacket(packet), "system policy\nprofile policy\napproved skill\nsaved preference");
	assert.ok(packet.totalTokenEstimate > 0);
	assert.equal(packet.blocks.find(({ kind }) => kind === "system_policy")?.required, true);
	assert.equal(packet.blocks.find(({ kind }) => kind === "user_request")?.required, true);
	assert.equal(packet.blocks.find(({ kind }) => kind === "memories")?.required, false);
	assert.equal(packet.blocks.find(({ kind }) => kind === "skills")?.required, false);
	assert.equal(packet.blocks.find(({ kind }) => kind === "skills")?.placement, "system");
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
		blocks: [{ kind: "user_request", content: "hello", placement: "request", required: false }],
	});
	assert.equal(renderContextPacket(packet), undefined);
	assert.equal(packet.blocks[0]?.required, true);
});

test("derives a phase packet from shared blocks and phase-specific evidence", () => {
	const base = createContextPacket({
		runId: "run-phase",
		sessionId: "session-phase",
		phase: "planning",
		profileVersion: "profile-3",
		memoryIndexVersion: 4,
		workspaceRevision: "workspace-1",
		taskRevision: 1,
		blocks: [
			{ kind: "system_policy", content: "policy" },
			{ kind: "user_request", content: "fix the bug" },
			{ kind: "memories", content: "project convention" },
			{ kind: "skills", content: "approved workflow" },
			{ kind: "evidence", content: "initial source" },
		],
	});
	const memories = base.blocks.find(({ kind }) => kind === "memories");
	const skills = base.blocks.find(({ kind }) => kind === "skills");
	const packet = deriveContextPacket(base, {
		phase: "testing",
		taskRevision: 2,
		baseBlockKinds: ["system_policy", "user_request", "memories", "skills"],
		blocks: [
			{ kind: "task_state", content: "test objective", placement: "system" },
			{ kind: "evidence", content: "current patch" },
		],
	});

	assert.equal(packet.parentPacketId, base.packetId);
	assert.equal(packet.phase, "testing");
	assert.equal(packet.taskRevision, 2);
	assert.equal(packet.profileVersion, "profile-3");
	assert.equal(packet.blocks.find(({ kind }) => kind === "memories"), memories);
	assert.equal(packet.blocks.find(({ kind }) => kind === "skills"), skills);
	assert.equal(packet.blocks.some(({ content }) => content === "initial source"), false);
	assert.equal(renderContextRequest(packet), "fix the bug\n\ncurrent patch");
	assert.match(renderContextPacket(packet) ?? "", /test objective/);
	assert.equal(contextPacketMetadata(packet).blocks.some((block) => "content" in block), false);
});

test("includes block format in the context fingerprint", () => {
	const text = createContextPacket({
		sessionId: "session-format-fingerprint",
		phase: "execution",
		blocks: [{ kind: "evidence", content: "same evidence" }],
	});
	const log = createContextPacket({
		sessionId: "session-format-fingerprint",
		phase: "execution",
		blocks: [{ kind: "evidence", format: "log", content: "same evidence" }],
	});

	assert.notEqual(text.contextHash, log.contextHash);
});

test("stores context versions in the run checkpoint and reports block refreshes", () => {
	const trace = new RunTrace([{ id: "memory-1", version: 2, kind: "semantic", reasons: ["same_project"] }], []);
	const base = createContextPacket({
		runId: "run-cache",
		sessionId: "session-cache",
		phase: "planning",
		profileVersion: "profile-5",
		memoryIndexVersion: 7,
		workspaceRevision: "workspace-1",
		taskRevision: 1,
		blocks: [
			{ kind: "system_policy", content: "policy" },
			{ kind: "user_request", content: "fix counter" },
			{ kind: "memories", content: "project convention", sourceRef: "memory-1", sourceVersion: "2" },
			{ kind: "evidence", content: "initial source", sourceRef: "source-1", sourceVersion: "workspace-1" },
		],
	});
	trace.setContextPacket(contextPacketMetadata(base));
	const firstCheckpoint = trace.checkpoint().context;
	assert.ok(firstCheckpoint);
	assert.equal(firstCheckpoint.contextHash, base.contextHash);
	assert.equal(firstCheckpoint.memoryIndexVersion, 7);
	assert.equal(firstCheckpoint.workspaceRevision, "workspace-1");
	assert.deepEqual(firstCheckpoint.memoryReferences, [{ id: "memory-1", version: 2 }]);
	assert.equal(firstCheckpoint.refresh.disposition, "cold");

	const testing = deriveContextPacket(base, {
		phase: "testing",
		taskRevision: 2,
		workspaceRevision: "workspace-2",
		baseBlockKinds: ["system_policy", "user_request", "memories"],
		blocks: [
			{ kind: "task_state", content: "test objective" },
			{ kind: "evidence", content: "current diff", sourceRef: "workspace-diff", sourceVersion: "workspace-2" },
		],
	});
	trace.setContextPacket(contextPacketMetadata(testing));
	const phaseCheckpoint = trace.checkpoint().context;
	assert.ok(phaseCheckpoint);
	assert.notEqual(phaseCheckpoint.contextHash, firstCheckpoint.contextHash);
	assert.equal(phaseCheckpoint.phase, "testing");
	assert.equal(phaseCheckpoint.workspaceRevision, "workspace-2");
	assert.equal(phaseCheckpoint.refresh.disposition, "partial");
	assert.deepEqual(phaseCheckpoint.refresh.reasons, ["workspace_changed", "phase_changed", "task_revision_changed"]);
	assert.ok(phaseCheckpoint.refresh.unchangedBlocks.includes("memories"));
	assert.ok(phaseCheckpoint.refresh.refreshedBlocks.includes("task_state"));

	const refreshedMemories = createContextPacket({
		runId: "run-cache",
		sessionId: "session-cache",
		phase: "testing",
		profileVersion: "profile-5",
		memoryIndexVersion: 8,
		workspaceRevision: "workspace-2",
		taskRevision: 2,
		blocks: [
			{ kind: "system_policy", content: "policy" },
			{ kind: "user_request", content: "fix counter" },
			{ kind: "memories", content: "updated project convention", sourceRef: "memory-1", sourceVersion: "3" },
			{ kind: "task_state", content: "test objective" },
			{ kind: "evidence", content: "current diff", sourceRef: "workspace-diff", sourceVersion: "workspace-2" },
		],
	});
	trace.setContextPacket(contextPacketMetadata(refreshedMemories));
	const refreshed = trace.checkpoint().context;
	assert.ok(refreshed);
	assert.notEqual(refreshed.contextHash, phaseCheckpoint.contextHash);
	assert.equal(refreshed.refresh.disposition, "partial");
	assert.deepEqual(refreshed.refresh.reasons, ["memory_index_changed"]);
	assert.deepEqual(refreshed.refresh.refreshedBlocks, ["memories"]);
	assert.ok(refreshed.refresh.unchangedBlocks.includes("system_policy"));
	assert.ok(refreshed.refresh.unchangedBlocks.includes("evidence"));
	assert.doesNotMatch(JSON.stringify(refreshed), /project convention|initial source|current diff|updated project convention/);

	const recovered = new RunTrace([], [], trace.checkpoint());
	assert.deepEqual(recovered.checkpoint().context, refreshed);
	const run = recovered.finish(null, "completed", 1);
	const contextStep = run.steps.find(({ kind }) => kind === "context");
	assert.equal(contextStep?.kind, "context");
	if (contextStep?.kind !== "context") assert.fail();
	assert.deepEqual(contextStep.checkpoint, refreshed);
});

test("refresh tracking notices block format and rendering policy changes", () => {
	const trace = new RunTrace([], []);
	const base = createContextPacket({
		sessionId: "session-block-policy-refresh",
		phase: "execution",
		blocks: [
			{ kind: "system_policy", content: "policy" },
			{ kind: "evidence", format: "code", content: "same evidence", priority: 60, placement: "request" },
		],
	});
	trace.setContextPacket(contextPacketMetadata(base));
	const changed = createContextPacket({
		sessionId: "session-block-policy-refresh",
		phase: "execution",
		blocks: [
			{ kind: "system_policy", content: "policy" },
			{ kind: "evidence", format: "log", content: "same evidence", priority: 61, required: true, placement: "system" },
		],
	});
	trace.setContextPacket(contextPacketMetadata(changed));
	const refresh = trace.checkpoint().context?.refresh;

	assert.ok(refresh);
	assert.equal(refresh.disposition, "partial");
	assert.deepEqual(refresh.refreshedBlocks, ["evidence"]);
	assert.ok(refresh.unchangedBlocks.includes("system_policy"));
});
