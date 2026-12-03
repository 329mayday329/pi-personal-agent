// Validates the chronological split and keeps rejected profiles inactive.

import assert from "node:assert/strict";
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
		assert.deepEqual(evolved.candidate.trainingIds, ids.slice(0, 20).reverse());
		assert.deepEqual(evolved.candidate.heldOutIds, ids.slice(20).reverse());
		assert.deepEqual(evolved.candidate.evaluation.scores, [
			{ key: "architectureFirst", observations: 10, baseline: 10, candidate: 0 },
		]);
		assert.equal(evolution.activate(evolved.candidate.version), false);
		assert.equal(evolution.active(), null);
	} finally {
		evolution.close();
		traces.close();
	}
});
