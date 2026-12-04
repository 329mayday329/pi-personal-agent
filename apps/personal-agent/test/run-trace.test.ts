import assert from "node:assert/strict";
import { test } from "node:test";
import { CODING_PATCH_PREVIEW } from "../src/runtime-tools.ts";
import { replayRun, RunTrace, type RunTraceCheckpoint } from "../src/run-trace.ts";

test("恢复轨迹时将未完成工具动作标为中断，并只保存工具摘要指纹", () => {
	let saved: RunTraceCheckpoint | undefined;
	const first = new RunTrace([], [], undefined, (checkpoint) => { saved = structuredClone(checkpoint); });
	const finishTool = first.startTool(CODING_PATCH_PREVIEW, {
		path: "PrivateToken.java", before: "SECRET_BEFORE", after: "SECRET_AFTER",
	}, 1);
	assert.ok(saved);
	const started = saved.steps.find((step) => step.kind === "tool");
	assert.equal(started?.kind, "tool");
	if (started?.kind !== "tool") throw new Error("tool action was not checkpointed");
	assert.equal(started.observation.kind, "pending");
	const interrupted = structuredClone(saved);
	finishTool({ text: "SECRET_BEFORE -> SECRET_AFTER" }, 12);
	assert.ok(saved);
	assert.doesNotMatch(JSON.stringify(saved), /PrivateToken|SECRET_BEFORE|SECRET_AFTER/);
	const patch = saved.steps.find((step) => step.kind === "tool");
	assert.equal(patch?.kind, "tool");
	if (patch?.kind !== "tool") throw new Error("completed tool action was not checkpointed");
	assert.equal(patch.action.name, "patch-preview");
	assert.equal(patch.observation.kind, "returned");
	assert.equal(patch.observation.digest?.length, 64);

	const recovered = new RunTrace([], [], interrupted, (checkpoint) => { saved = structuredClone(checkpoint); });
	const action = recovered.checkpoint().steps.find((step) => step.kind === "tool");
	assert.equal(action?.kind, "tool");
	if (action?.kind !== "tool") throw new Error("recovered tool action is missing");
	assert.deepEqual(action.observation, { kind: "failed", reason: "interrupted" });
	assert.deepEqual(replayRun(recovered.finish(null, "completed", 20)).divergences, []);
});
