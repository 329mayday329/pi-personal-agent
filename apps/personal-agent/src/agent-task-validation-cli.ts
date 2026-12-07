// Validates a repository benchmark suite without starting Pi or calling a model.

import { parseArgs } from "node:util";
import { loadAgentTaskRepositorySuite } from "./agent-task-suite-loader.ts";

const { values } = parseArgs({
	options: {
		suite: { type: "string" },
		source: { type: "string", multiple: true },
	},
	strict: true,
	allowPositionals: false,
});

if (values.suite === undefined || values.source === undefined) {
	throw new Error("usage: benchmark:tasks:validate --suite <suite.json> --source <project-id=directory> --source <project-id=directory>");
}

const sourceDirectories = new Map<string, string>();
for (const source of values.source) {
	const separator = source.indexOf("=");
	const projectId = separator < 0 ? "" : source.slice(0, separator).trim();
	const directory = separator < 0 ? "" : source.slice(separator + 1).trim();
	if (projectId === "" || directory === "" || sourceDirectories.has(projectId)) {
		throw new Error("each --source must be a unique project-id=directory pair");
	}
	sourceDirectories.set(projectId, directory);
}

const result = await loadAgentTaskRepositorySuite(values.suite, sourceDirectories);
if (result.kind === "invalid") {
	process.stdout.write(`${JSON.stringify({ valid: false, issues: result.issues, sources: result.sources }, null, 2)}\n`);
	process.exitCode = 1;
} else {
	process.stdout.write(`${JSON.stringify({
		valid: true,
		suite: { id: result.suite.id, version: result.suite.version, cases: result.suite.cases.length },
		counts: result.counts,
		warnings: result.warnings,
		sources: result.sources,
	}, null, 2)}\n`);
}
