// Scores an answer artifact against the versioned simulated Agent Task Benchmark.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	SIMULATED_AGENT_TASK_BENCHMARK,
	SIMULATED_AGENT_TASK_SOURCE_SNAPSHOT,
} from "./agent-task-simulated-suite.ts";
import {
	evaluateAgentTaskSuite,
	parseAgentTaskAnswerArtifact,
} from "./agent-task-suite-runner.ts";

async function main(): Promise<void> {
	const answerFile = process.argv[2];
	if (answerFile === undefined) throw new Error("usage: benchmark:tasks <answers.json>");
	const contents = await readFile(resolve(answerFile), "utf8");
	const value: unknown = JSON.parse(contents);
	const parsed = parseAgentTaskAnswerArtifact(value, SIMULATED_AGENT_TASK_BENCHMARK);
	if (parsed.kind === "invalid") throw new Error(`invalid answer artifact: ${parsed.reason}`);
	const report = evaluateAgentTaskSuite(
		SIMULATED_AGENT_TASK_BENCHMARK,
		parsed.artifact,
		[{ projectId: "simulated-shortlink-main", snapshot: SIMULATED_AGENT_TASK_SOURCE_SNAPSHOT }],
	);
	process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

await main();
