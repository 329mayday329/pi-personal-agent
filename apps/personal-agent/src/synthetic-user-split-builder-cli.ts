// Builds the versioned physical split files for the Synthetic User Benchmark.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSyntheticUserSplits } from "./synthetic-user-split-builder.ts";

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
const benchmarkDirectory = join(sourceDirectory, "../benchmarks/synthetic-user");
const manifest = await buildSyntheticUserSplits(
	join(benchmarkDirectory, "synthetic-user-suite.v1.json"),
	benchmarkDirectory,
);
process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
