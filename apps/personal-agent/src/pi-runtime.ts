// Runs a text turn through Pi while leaving its transcript in the Pi Session Store.

import { execFile } from "node:child_process";
import type { AgentRuntime } from "./session-manager.ts";

export function createPiRuntime(piEntry: string, sessionDir: string, cwd: string): AgentRuntime {
	return (sessionId, message, systemContext) =>
		new Promise((resolve, reject) => {
			const env = { ...process.env };
			delete env.PERSONAL_AGENT_TOKEN;
			const child = execFile(
				process.execPath,
				[
					piEntry,
					"--print",
					"--session-id",
					sessionId,
					"--session-dir",
					sessionDir,
					"--no-tools",
					"--no-extensions",
					"--no-mcp",
					"--no-skills",
					"--no-prompt-templates",
					"--no-context-files",
					...(systemContext === undefined ? [] : ["--append-system-prompt", systemContext]),
				],
				{ cwd, env, timeout: 120_000 },
				(error, stdout) => {
					if (error) reject(error);
					else resolve(stdout.trimEnd());
				},
			);
			// The message goes through stdin so it cannot become a CLI flag or an @file argument.
			child.stdin?.on("error", reject).end(message);
		});
}
