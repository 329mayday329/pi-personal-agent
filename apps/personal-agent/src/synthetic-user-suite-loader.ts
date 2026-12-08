// Loads and validates the versioned synthetic-user benchmark suite.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import {
	validateSyntheticUserSplit, validateSyntheticUserSuite,
	type BenchmarkSplit, type SyntheticUserSuiteCounts, type SyntheticUserSuite,
} from "./synthetic-user-benchmark-config.ts";

export type SyntheticUserSuiteLoadResult =
	| {
		kind: "valid";
		suite: SyntheticUserSuite;
		suiteSha256: string;
		counts: SyntheticUserSuiteCounts;
		warnings: readonly string[];
	}
	| { kind: "invalid"; issues: readonly string[]; warnings: readonly string[] };

/** Reads a suite file, validates its data contract and isolation rules, and fingerprints its exact bytes. */
export async function loadSyntheticUserSuite(path: string): Promise<SyntheticUserSuiteLoadResult> {
	return loadSuiteFile(path, validateSyntheticUserSuite);
}

/** Reads only the canonical file for the requested split and validates its exact split membership. */
export async function loadSyntheticUserSplit(path: string, split: BenchmarkSplit): Promise<SyntheticUserSuiteLoadResult> {
	const expectedName = `synthetic-user-suite.${split}.v1.json`;
	if (basename(path) !== expectedName) return { kind: "invalid", issues: ["suite_split_path_invalid"], warnings: [] };
	return loadSuiteFile(path, (value) => validateSyntheticUserSplit(value, split));
}

async function loadSuiteFile(
	path: string,
	validate: (value: unknown) => ReturnType<typeof validateSyntheticUserSuite>,
): Promise<SyntheticUserSuiteLoadResult> {
	let source: string;
	try {
		source = await readFile(path, "utf8");
	} catch {
		return { kind: "invalid", issues: ["suite_read_failed"], warnings: [] };
	}
	let value: unknown;
	try {
		value = JSON.parse(source);
	} catch {
		return { kind: "invalid", issues: ["suite_json_invalid"], warnings: [] };
	}
	const validated = validate(value);
	if (validated.kind === "invalid") return validated;
	return {
		kind: "valid",
		suite: validated.suite,
		suiteSha256: createHash("sha256").update(source, "utf8").digest("hex"),
		counts: validated.counts,
		warnings: validated.warnings,
	};
}
