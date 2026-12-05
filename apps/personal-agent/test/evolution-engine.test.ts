// Validates the chronological split and keeps rejected profiles inactive.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EvolutionEngine } from "../src/evolution-engine.ts";
import { TrajectoryStore } from "../src/trajectory-store.ts";

test("requires enough feedback and refuses a profile contradicted by the held-out runs", () => {
	const traces = new TrajectoryStore(":memory:");
	const evolution = new EvolutionEngine(":memory:", traces);
	try {
		assert.deepEqual(evolution.evolve(0), { kind: "insufficient_feedback", available: 0 });
		const ids = [];
		for (let index = 0; index < 30; index++) {
			const id = traces.record({
				sessionId: `sample-${index}`,
				taskKind: "java-research",
				preferences: null,
				sourceCount: 2,
				startedAt: index,
				elapsedMs: 10,
				outcome: "completed",
			});
			ids.push(id);
			traces.feedback(id, { architectureFirst: index < 20 });
		}
		const evolved = evolution.evolve(100);
		assert.equal(evolved.kind, "rejected");
		if (evolved.kind !== "rejected") assert.fail();
		assert.deepEqual(evolved.candidate.candidate.trainingIds, ids.slice(0, 20).reverse());
		assert.deepEqual(evolved.candidate.candidate.heldOutIds, ids.slice(20).reverse());
		assert.deepEqual(evolved.candidate.candidate.evaluation.scores, [
			{ key: "architectureFirst", observations: 10, baseline: 10, candidate: 0 },
		]);
		assert.equal(evolved.candidate.candidate.status, "rejected");
		assert.equal(evolution.approve(evolved.candidate.profile.version, 200), false);
		assert.equal(evolution.activate(evolved.candidate.profile.version, 200), false);
		assert.equal(evolution.active(), null);
	} finally {
		evolution.close();
		traces.close();
	}
});

test("caches resolved profiles and invalidates the cache when a profile is deployed", () => {
	const traces = new TrajectoryStore(":memory:");
	const evolution = new EvolutionEngine(":memory:", traces);
	try {
		const projectId = "shortlink-main";
		const scope = { kind: "project-task", projectId, taskKind: "repo-research" } as const;
		const initial = evolution.resolve("repo-research", null, projectId, 1);
		assert.equal(evolution.resolve("repo-research", null, projectId, 2), initial);

		const saved = evolution.saveProfile(scope, { context: { memoryLimit: 3 } }, null, 3);
		assert.ok(saved);
		const deployed = evolution.resolve("repo-research", null, projectId, 4);
		assert.notEqual(deployed, initial);
		assert.equal(deployed.config.context?.memoryLimit, 3);
		assert.equal(evolution.resolve("repo-research", null, projectId, 5), deployed);

		assert.equal(evolution.selectProfile(scope, null, 6), true);
		assert.equal(evolution.resolve("repo-research", null, projectId, 7).config.context?.memoryLimit, undefined);
	} finally {
		evolution.close();
		traces.close();
	}
});

test("migrates the previously active Java profile into the versioned store", async (context) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-profile-migration-"));
	context.after(() => rm(directory, { recursive: true, force: true }));
	const path = join(directory, "evolution.sqlite");
	const legacy = new DatabaseSync(path);
	legacy.exec(`
		CREATE TABLE profiles (version INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, proposal TEXT NOT NULL);
		CREATE TABLE profile_selection (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER);
		INSERT INTO profile_selection (id, version) VALUES (1, 7);
	`);
	legacy.prepare("INSERT INTO profiles (version, created_at, proposal) VALUES (?, ?, ?)").run(
		7,
		123,
		JSON.stringify({
			baseVersion: null,
			profile: { architectureFirst: true, traceCalls: true, conciseCode: true, interviewSummary: true },
			trainingIds: ["train-1"],
			heldOutIds: ["held-out-1"],
			evaluation: {
				passed: true,
				scores: [{ key: "architectureFirst", observations: 3, baseline: 0, candidate: 3 }],
			},
		}),
	);
	legacy.close();
	const traces = new TrajectoryStore(":memory:");
	const evolution = new EvolutionEngine(path, traces);
	try {
		assert.equal(evolution.active()?.profile.version, 7);
		assert.equal(evolution.active()?.candidate.status, "approved");
		const snapshot = evolution.resolve("java-research", null, undefined, 456);
		assert.equal(snapshot.profileVersions[0].version, 7);
		assert.equal(snapshot.config.planning?.javaResearch?.traceCalls, true);
		assert.equal(snapshot.config.interaction?.javaResearch?.interviewSummary, true);
	} finally {
		evolution.close();
		traces.close();
	}
});
