// Runs a text turn through Pi while leaving its transcript in the Pi Session Store.

import { execFile, fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isToolInvocation, type TurnTools, toolError } from "./runtime-tools.ts";
import type { AgentRuntime } from "./session-manager.ts";

const PI_TOOLS = fileURLToPath(new URL("./pi-tools.mjs", import.meta.url));
const MAX_OUTPUT_BYTES = 1024 * 1024;
const TIMEOUT_MS = 120_000;

export function createPiRuntime(piEntry: string, sessionDir: string, cwd: string): AgentRuntime {
	return (sessionId, message, systemContext, tools) => runPi(piEntry, cwd, message, systemContext, {
		kind: "persistent",
		sessionId,
		sessionDir,
	}, tools);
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
	tools?: TurnTools,
): Promise<string> {
	const env = { ...process.env };
	delete env.PERSONAL_AGENT_TOKEN;
	delete env.QQ_MAIL_APP_PASSWORD;
	const sessionArgs = session.kind === "persistent"
		? ["--session-id", session.sessionId, "--session-dir", session.sessionDir]
		: ["--no-session"];
	const args = [
		"--print",
		...sessionArgs,
		...(tools === undefined ? ["--no-tools"] : ["--extension", PI_TOOLS, "--tools", tools.names.join(",")]),
		"--no-extensions",
		"--no-mcp",
		"--no-skills",
		"--no-prompt-templates",
		"--no-context-files",
		...(systemContext === undefined ? [] : ["--append-system-prompt", systemContext]),
	];
	if (tools !== undefined) return runWithTools(piEntry, args, { cwd, env }, message, tools);
	return new Promise((resolve, reject) => {
		const child = execFile(
			process.execPath,
			[piEntry, ...args],
			{ cwd, env, timeout: TIMEOUT_MS },
			(error, stdout) => {
				if (error) reject(error);
				else resolve(stdout.trimEnd());
			},
		);
		// The message goes through stdin so it cannot become a CLI flag or an @file argument.
		child.stdin?.on("error", reject).end(message);
	});
}

function runWithTools(
	piEntry: string,
	args: string[],
	options: { cwd: string; env: NodeJS.ProcessEnv },
	message: string,
	tools: TurnTools,
): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = fork(piEntry, args, {
			...options,
			execArgv: [],
			stdio: ["pipe", "pipe", "ignore", "ipc"],
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		const chunks: Buffer[] = [];
		let bytes = 0;
		child.stdout?.on("data", (chunk: Buffer) => {
			bytes += chunk.length;
			if (bytes > MAX_OUTPUT_BYTES) {
				reject(new Error("Pi output exceeded the output limit."));
				child.kill();
			} else {
				chunks.push(chunk);
			}
		});
		child.on("message", (request: unknown) => {
			if (!isToolInvocation(request)) return;
			const result = tools.names.includes(request.name)
				? tools.invoke(request.name, request.args).catch(() => toolError("工具执行失败。"))
				: Promise.resolve(toolError("此任务未授权该工具。"));
			void result.then((output) => {
				if (child.connected) child.send({ kind: "tool_reply", id: request.id, output }, () => {});
			});
		});
		child.on("error", reject);
		child.once("close", (code) => {
			if (code === 0) resolve(Buffer.concat(chunks).toString("utf8").trimEnd());
			else reject(new Error(`Pi exited with code ${code}.`));
		});
		child.stdin?.on("error", reject).end(message);
	});
}
