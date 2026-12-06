// Scores an answer artifact against the selected versioned Agent Task Benchmark.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	evaluateAgentTaskSuite,
	parseAgentTaskAnswerArtifact,
} from "./agent-task-suite-runner.ts";
import { selectAgentTaskBenchmarkSuite } from "./agent-task-suite-selection.ts";

async function main(): Promise<void> {
	const { values, positionals } = parseArgs({
		options: {
			suite: { type: "string" },
			source: { type: "string", multiple: true },
		},
		strict: true,
		allowPositionals: true,
	});
	const answerFile = positionals[0];
	if (answerFile === undefined || positionals.length !== 1) {
		throw new Error("usage: benchmark:tasks [--suite <suite.json> --source <project-id=directory> ...] <answers.json>");
	}
	const selection = await selectAgentTaskBenchmarkSuite(values.suite, values.source ?? []);
	if (selection.kind === "invalid") {
		process.stdout.write(`${JSON.stringify({ valid: false, issues: selection.issues }, null, 2)}\n`);
		process.exitCode = 1;
		return;
	}
	const contents = await readFile(resolve(answerFile), "utf8");
	const value: unknown = JSON.parse(contents);
	const parsed = parseAgentTaskAnswerArtifact(value, selection.suite);
	if (parsed.kind === "invalid") throw new Error(`invalid answer artifact: ${parsed.reason}`);
	const report = evaluateAgentTaskSuite(
		selection.suite,
		parsed.artifact,
		selection.snapshots,
	);
	process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

await main();
