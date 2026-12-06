// Executes one Agent Task Benchmark split with the selected Pi provider and model.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createPiEvaluationRuntime } from "./pi-runtime.ts";
import { SIMULATED_AGENT_TASK_BENCHMARK, SIMULATED_AGENT_TASK_SOURCE_SNAPSHOT } from "./agent-task-simulated-suite.ts";
import { runAgentTaskBenchmark } from "./agent-task-execution.ts";
import type { BenchmarkSplit } from "./agent-task-evaluator.ts";

const { values } = parseArgs({
	options: {
		"pi-entry": { type: "string" },
		provider: { type: "string" },
		model: { type: "string" },
		split: { type: "string" },
		repetitions: { type: "string", default: "1" },
		output: { type: "string" },
	},
});

const split = benchmarkSplit(values.split);
const repetitions = Number(values.repetitions);
if (values["pi-entry"] === undefined || values.provider === undefined || !identifier(values.provider) ||
	values.model === undefined || !identifier(values.model) || split === undefined ||
	!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 5 || values.output === undefined) {
	throw new Error("usage: benchmark:tasks:run --pi-entry <path> --provider <name> --model <name> --split <train|validation|test> --output <file.json> [--repetitions 1..5]");
}

const outputPath = resolve(values.output);
await mkdir(dirname(outputPath), { recursive: true });
const report = await runAgentTaskBenchmark(
	SIMULATED_AGENT_TASK_BENCHMARK,
	{ provider: values.provider, model: values.model, split, repetitions },
	[{ projectId: "simulated-shortlink-main", snapshot: SIMULATED_AGENT_TASK_SOURCE_SNAPSHOT }],
	createPiEvaluationRuntime(resolve(values["pi-entry"]), process.cwd()),
);
const contents = `${JSON.stringify(report, null, 2)}\n`;
await writeFile(outputPath, contents, { encoding: "utf8", flag: "wx" });
process.stdout.write(`${JSON.stringify({ outputPath, metadata: report.metadata, summary: report.summary }, null, 2)}\n`);

function benchmarkSplit(value: string | undefined): BenchmarkSplit | undefined {
	if (value === "train" || value === "validation" || value === "test") return value;
	return undefined;
}

function identifier(value: string): boolean {
	return /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value);
}
