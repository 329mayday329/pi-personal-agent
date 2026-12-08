// Loads and validates the versioned synthetic-user benchmark suite.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { validateSyntheticUserSuite, type SyntheticUserSuiteCounts, type SyntheticUserSuite } from "./synthetic-user-benchmark-config.ts";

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
	const validated = validateSyntheticUserSuite(value);
	if (validated.kind === "invalid") return validated;
	return {
		kind: "valid",
		suite: validated.suite,
		suiteSha256: createHash("sha256").update(source, "utf8").digest("hex"),
		counts: validated.counts,
		warnings: validated.warnings,
	};
}
