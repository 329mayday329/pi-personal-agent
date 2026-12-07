// Selects either the built-in simulated suite or a validated repository suite for CLI commands.

import type { AgentTaskSourceCheck } from "./agent-task-suite-loader.ts";
import type { AgentTaskBenchmarkSuite } from "./agent-task-evaluator.ts";
import type { AgentTaskRepositorySuite } from "./agent-task-benchmark-config.ts";
import { SIMULATED_AGENT_TASK_BENCHMARK, SIMULATED_AGENT_TASK_SOURCE_SNAPSHOT } from "./agent-task-simulated-suite.ts";
import type { AgentTaskPinnedProjectSnapshot } from "./agent-task-suite-runner.ts";
import { loadAgentTaskRepositorySuite } from "./agent-task-suite-loader.ts";

export type AgentTaskBenchmarkSelection =
	| {
		kind: "valid";
		origin: "simulated";
		suite: AgentTaskBenchmarkSuite;
		snapshots: readonly AgentTaskPinnedProjectSnapshot[];
		suiteSha256: null;
		sources: readonly [];
	}
	| {
		kind: "valid";
		origin: "repository_snapshot";
		suite: AgentTaskRepositorySuite;
		snapshots: readonly AgentTaskPinnedProjectSnapshot[];
		suiteSha256: string;
		sources: readonly AgentTaskSourceCheck[];
	}
	| { kind: "invalid"; issues: readonly string[] };

/** Chooses the simulated default or loads the explicitly selected, validated repository suite. */
export async function selectAgentTaskBenchmarkSuite(
	suitePath: string | undefined,
	sourceArguments: readonly string[],
): Promise<AgentTaskBenchmarkSelection> {
	if (suitePath === undefined) {
		if (sourceArguments.length > 0) return { kind: "invalid", issues: ["sources_require_suite"] };
		return {
			kind: "valid",
			origin: "simulated",
			suite: SIMULATED_AGENT_TASK_BENCHMARK,
			snapshots: [{ projectId: "simulated-shortlink-main", snapshot: SIMULATED_AGENT_TASK_SOURCE_SNAPSHOT }],
			suiteSha256: null,
			sources: [],
		};
	}
	const sourceDirectories = new Map<string, string>();
	for (const source of sourceArguments) {
		const separator = source.indexOf("=");
		const projectId = separator < 0 ? "" : source.slice(0, separator).trim();
		const directory = separator < 0 ? "" : source.slice(separator + 1).trim();
		if (projectId === "" || directory === "" || sourceDirectories.has(projectId)) {
			return { kind: "invalid", issues: ["source_argument_invalid"] };
		}
		sourceDirectories.set(projectId, directory);
	}
	const loaded = await loadAgentTaskRepositorySuite(suitePath, sourceDirectories);
	if (loaded.kind === "invalid") return loaded;
	return {
		kind: "valid",
		origin: "repository_snapshot",
		suite: loaded.suite,
		snapshots: loaded.snapshots,
		suiteSha256: loaded.suiteSha256,
		sources: loaded.sources,
	};
}
