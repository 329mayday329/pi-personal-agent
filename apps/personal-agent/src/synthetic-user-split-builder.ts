// Mechanically exports the validated Synthetic User suite into physical split files.

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { loadSyntheticUserSuite } from "./synthetic-user-suite-loader.ts";
import { BENCHMARK_SPLITS, type BenchmarkSplit, type SyntheticUserSuite } from "./synthetic-user-benchmark-config.ts";

export type SyntheticUserSplitManifest = {
	schemaVersion: "1.0.0";
	suiteId: string;
	suiteVersion: string;
	source: { file: string; sha256: string };
	validation: { status: "passed"; warningCount: number; exactCrossSplitLeakage: "passed"; nearDuplicateWarningCount: number };
	files: Record<BenchmarkSplit, { file: string; sha256: string; personaCount: number; scenarioCount: number }>;
};

/** Writes Train, Validation, and Test split files with hashes without returning split contents. */
export async function buildSyntheticUserSplits(sourcePath: string, outputDirectory: string): Promise<SyntheticUserSplitManifest> {
	const loaded = await loadSyntheticUserSuite(sourcePath);
	if (loaded.kind === "invalid") throw new Error(`synthetic_user_suite_invalid:${loaded.issues.join(",")}`);
	const destination = resolve(outputDirectory);
	await mkdir(destination, { recursive: true });
	const files = {} as Record<BenchmarkSplit, SyntheticUserSplitManifest["files"][BenchmarkSplit]>;
	for (const split of BENCHMARK_SPLITS) {
		const suite = suiteForSplit(loaded.suite, split);
		const file = `synthetic-user-suite.${split}.v1.json`;
		const source = `${JSON.stringify(suite, null, 2)}\n`;
		await writeFile(join(destination, file), source, "utf8");
		files[split] = {
			file,
			sha256: createHash("sha256").update(source, "utf8").digest("hex"),
			personaCount: suite.personas.length,
			scenarioCount: suite.scenarios.length,
		};
	}
	const manifest: SyntheticUserSplitManifest = {
		schemaVersion: "1.0.0",
		suiteId: loaded.suite.suiteId,
		suiteVersion: loaded.suite.version,
		source: { file: basename(sourcePath), sha256: loaded.suiteSha256 },
		validation: {
			status: "passed", warningCount: loaded.warnings.length, exactCrossSplitLeakage: "passed",
			nearDuplicateWarningCount: loaded.warnings.length,
		},
		files,
	};
	await writeFile(join(destination, "synthetic-user-split-manifest.v1.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
	return manifest;
}

function suiteForSplit(suite: SyntheticUserSuite, split: BenchmarkSplit): SyntheticUserSuite {
	return {
		suiteId: suite.suiteId,
		version: suite.version,
		origin: suite.origin,
		personas: suite.personas.filter((persona) => persona.split === split),
		scenarios: suite.scenarios.filter((scenario) => scenario.split === split),
	};
}
