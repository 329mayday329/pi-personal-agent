// Verifies physical split validation and rejects forbidden suite paths before file access.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSyntheticUserSplit } from "../src/synthetic-user-suite-loader.ts";
import { validateSyntheticUserSplit } from "../src/synthetic-user-benchmark-config.ts";

const benchmarkDirectory = fileURLToPath(new URL("../benchmarks/synthetic-user/", import.meta.url));
const validationPath = join(benchmarkDirectory, "synthetic-user-suite.validation.v1.json");

test("loads and fingerprints only the canonical Validation split", async () => {
	const source = await readFile(validationPath, "utf8");
	const loaded = await loadSyntheticUserSplit(validationPath, "validation");
	assert.equal(loaded.kind, "valid");
	if (loaded.kind === "valid") {
		assert.equal(loaded.counts.personaCount, 10);
		assert.equal(loaded.counts.scenarioCount, 10);
		assert.deepEqual(loaded.counts.splits, { train: 0, validation: 10, test: 0 });
		assert.equal(loaded.suiteSha256, createHash("sha256").update(source, "utf8").digest("hex"));
	}
});

test("loads Train from its physical file", async () => {
	const trainPath = join(benchmarkDirectory, "synthetic-user-suite.train.v1.json");
	const loaded = await loadSyntheticUserSplit(trainPath, "train");
	assert.equal(loaded.kind, "valid");
	if (loaded.kind === "valid") {
		assert.equal(loaded.counts.personaCount, 30);
		assert.equal(loaded.counts.scenarioCount, 30);
		assert.deepEqual(loaded.counts.splits, { train: 30, validation: 0, test: 0 });
	}
});

test("rejects the Test and full-suite paths before attempting to read them", async () => {
	for (const name of ["synthetic-user-suite.test.v1.json", "synthetic-user-suite.v1.json"]) {
		const result = await loadSyntheticUserSplit(join(benchmarkDirectory, name), "validation");
		assert.deepEqual(result, { kind: "invalid", issues: ["suite_split_path_invalid"], warnings: [] });
	}
});

test("split validator rejects mixed membership and incorrect split counts", async () => {
	const suite = JSON.parse(await readFile(validationPath, "utf8")) as {
		personas: { personaId: string; split: string }[];
		scenarios: { split: string }[];
	};
	const mismatchedPersonaId = suite.personas[0]!.personaId;
	suite.personas[0]!.split = "test";
	const result = validateSyntheticUserSplit(suite, "validation");
	assert.equal(result.kind, "invalid");
	if (result.kind === "invalid") {
		assert.ok(result.issues.includes("split_membership_invalid:validation"));
		assert.ok(result.issues.includes(`persona_split_mismatch:${mismatchedPersonaId}`));
	}
});

test("manifest records Test only as a count and fingerprint", async () => {
	const manifest = JSON.parse(await readFile(join(benchmarkDirectory, "synthetic-user-split-manifest.v1.json"), "utf8")) as {
		files: Record<string, { file: string; sha256: string; personaCount: number; scenarioCount: number }>;
	};
	assert.deepEqual(manifest.files.test, {
		file: "synthetic-user-suite.test.v1.json",
		personaCount: 10,
		scenarioCount: 10,
		sha256: manifest.files.test!.sha256,
	});
	assert.match(manifest.files.test!.sha256, /^[a-f0-9]{64}$/u);
});
