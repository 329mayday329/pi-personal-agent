// Executes one Agent Task Benchmark split with the selected Pi provider and model.

import { mkdir, realpath, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { arch, platform, release } from "node:os";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createPiEvaluationRuntime, PI_RUNTIME_TIMEOUT_MS } from "./pi-runtime.ts";
import { runAgentTaskBenchmark } from "./agent-task-execution.ts";
import { selectAgentTaskBenchmarkSuite } from "./agent-task-suite-selection.ts";
import type { BenchmarkSplit } from "./agent-task-evaluator.ts";

const { values } = parseArgs({
	options: {
		"pi-entry": { type: "string" },
		provider: { type: "string" },
		model: { type: "string" },
		split: { type: "string" },
		suite: { type: "string" },
		source: { type: "string", multiple: true },
		repetitions: { type: "string", default: "1" },
		"max-tool-calls": { type: "string", default: "24" },
		"task-family-id": { type: "string" },
		output: { type: "string" },
	},
});

const split = benchmarkSplit(values.split);
const repetitions = Number(values.repetitions);
const maxToolCalls = Number(values["max-tool-calls"]);
if (values["pi-entry"] === undefined || values.provider === undefined || !identifier(values.provider) ||
	values.model === undefined || !identifier(values.model) || split === undefined ||
	!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 5 ||
	!Number.isSafeInteger(maxToolCalls) || maxToolCalls < 1 ||
	(values["task-family-id"] !== undefined && !identifier(values["task-family-id"])) || values.output === undefined) {
	throw new Error("usage: benchmark:tasks:run --pi-entry <path> --provider <name> --model <name> --split <train|validation|test> --output <file.json> [--repetitions 1..5] [--max-tool-calls <positive integer>] [--task-family-id <id>] [--suite <suite.json> --source <project-id=directory> ...]");
}

const selection = await selectAgentTaskBenchmarkSuite(values.suite, values.source ?? []);
if (selection.kind === "invalid") {
	process.stdout.write(`${JSON.stringify({ valid: false, issues: selection.issues }, null, 2)}\n`);
	process.exitCode = 1;
} else {
	const outputPath = resolve(values.output);
	const piEntryPath = await realpath(resolve(values["pi-entry"]));
	const piCliVersion = execFileSync(process.execPath, [piEntryPath, "--version"], {
		cwd: process.cwd(),
		encoding: "utf8",
		timeout: 10_000,
		windowsHide: true,
	}).trim();
	if (piCliVersion === "") throw new Error("pi_version_unavailable");
	const startedAt = new Date().toISOString();
	await mkdir(dirname(outputPath), { recursive: true });
	const report = await runAgentTaskBenchmark(
		selection.suite,
		{
			provider: values.provider,
			model: values.model,
			split,
			repetitions,
			maxToolCalls,
			stopOnFailure: true,
			...(values["task-family-id"] === undefined ? {} : { taskFamilyId: values["task-family-id"] }),
		},
		selection.snapshots,
		createPiEvaluationRuntime(piEntryPath, process.cwd()),
	);
	const reportWithEnvironment = {
		...report,
		metadata: {
			...report.metadata,
			startedAt,
			piCliVersion,
			piEntryPath,
			nodeVersion: process.version,
			operatingSystem: { platform: platform(), release: release(), architecture: arch() },
			suiteSha256: selection.suiteSha256,
			sourceSnapshots: selection.sources,
			timeoutMs: PI_RUNTIME_TIMEOUT_MS,
		},
	};
	const contents = `${JSON.stringify(reportWithEnvironment, null, 2)}\n`;
	await writeFile(outputPath, contents, { encoding: "utf8", flag: "wx" });
	process.stdout.write(`${JSON.stringify({ outputPath, metadata: reportWithEnvironment.metadata, summary: report.summary }, null, 2)}\n`);
	if (report.summary.failed > 0 || report.summary.invalidBenchmarks > 0) process.exitCode = 1;
}

function benchmarkSplit(value: string | undefined): BenchmarkSplit | undefined {
	if (value === "train" || value === "validation" || value === "test") return value;
	return undefined;
}

function identifier(value: string): boolean {
	return /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value);
}
