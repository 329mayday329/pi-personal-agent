// Runs one allowed split of the Phase 2.3 real-model memory-quality benchmark.

import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { runSyntheticUserPhase23, type SyntheticUserPhase23Split } from "./synthetic-user-phase23-runner.ts";

const { values } = parseArgs({
	options: {
		split: { type: "string" },
		"suite-file": { type: "string" },
		"pi-entry": { type: "string" },
	},
});

const split = phase23Split(values.split);
if (split === undefined || values["suite-file"] === undefined || values["pi-entry"] === undefined) {
	throw new Error("usage: benchmark:synthetic-user:phase2.3 --split <train|validation> --suite-file <synthetic-user-suite.split.v1.json> --pi-entry <pi-cli-entry.js>");
}

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
const result = await runSyntheticUserPhase23({
	split,
	suitePath: resolve(values["suite-file"]),
	outputDirectory: join(sourceDirectory, "../benchmarks/synthetic-user"),
	piEntry: resolve(values["pi-entry"]),
});
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);

function phase23Split(value: string | undefined): SyntheticUserPhase23Split | undefined {
	if (value === "train" || value === "validation") return value;
	return undefined;
}
