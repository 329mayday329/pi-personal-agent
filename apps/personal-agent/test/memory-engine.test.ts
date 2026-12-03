// Explicit preferences persist across runs and can be updated or removed.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryEngine } from "../src/memory-engine.ts";

test("retains explicit Java preferences until the owner updates or removes them", async (context) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-"));
	context.after(() => rm(directory, { recursive: true, force: true }));
	const path = join(directory, "memory.sqlite");
	const preferences = { architectureFirst: true, traceCalls: true, conciseCode: true, interviewSummary: true };
	const initial = new MemoryEngine(path);
	try {
		assert.equal(initial.getJavaResearch(), null);
		initial.setJavaResearch(preferences);
	} finally {
		initial.close();
	}
	const reopened = new MemoryEngine(path);
	try {
		assert.deepEqual(reopened.getJavaResearch(), preferences);
		const updated = { ...preferences, interviewSummary: false };
		reopened.setJavaResearch(updated);
		assert.deepEqual(reopened.getJavaResearch(), updated);
		reopened.clearJavaResearch();
		assert.equal(reopened.getJavaResearch(), null);
	} finally {
		reopened.close();
	}
});
