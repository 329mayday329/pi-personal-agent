// Runs and writes the synthetic-user Phase 2 fake-runtime benchmark artifacts.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runSyntheticUserPhase2 } from "./synthetic-user-phase2-runner.ts";

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
const benchmarkDirectory = join(sourceDirectory, "../benchmarks/synthetic-user");
const results = await runSyntheticUserPhase2(
	join(benchmarkDirectory, "synthetic-user-suite.v1.json"),
	benchmarkDirectory,
);

console.log(JSON.stringify({
	phase: results.phase,
	scenarios: results.componentMemory.observations.length,
	workflowTasks: results.workflowIntegration.executedTaskCount,
	providerCallCount: results.runtime.providerCallCount,
	modelUsageEventCount: results.runtime.modelUsageEventCount,
	results: join(benchmarkDirectory, "phase2-fake-runtime-results.json"),
	report: join(benchmarkDirectory, "PHASE2_REPORT.md"),
}, null, 2));
