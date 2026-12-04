// Runs a text turn through Pi while leaving its transcript in the Pi Session Store.

import { execFile } from "node:child_process";
import type { AgentRuntime } from "./session-manager.ts";

export function createPiRuntime(piEntry: string, sessionDir: string, cwd: string): AgentRuntime {
	return (sessionId, message, systemContext) => runPi(piEntry, cwd, message, systemContext, {
		kind: "persistent",
		sessionId,
		sessionDir,
	});
}

export function createPiPrompt(piEntry: string, cwd: string): (message: string, systemContext: string) => Promise<string> {
	return (message, systemContext) => runPi(piEntry, cwd, message, systemContext, { kind: "ephemeral" });
}

type SessionMode = { kind: "persistent"; sessionId: string; sessionDir: string } | { kind: "ephemeral" };

function runPi(
	piEntry: string,
	cwd: string,
	message: string,
	systemContext: string | undefined,
	session: SessionMode,
): Promise<string> {
	return new Promise((resolve, reject) => {
		const env = { ...process.env };
		delete env.PERSONAL_AGENT_TOKEN;
		const sessionArgs = session.kind === "persistent"
			? ["--session-id", session.sessionId, "--session-dir", session.sessionDir]
			: ["--no-session"];
		const child = execFile(
			process.execPath,
			[
				piEntry,
				"--print",
				...sessionArgs,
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
