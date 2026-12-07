// Runs a text turn through Pi while leaving its transcript in the Pi Session Store.

import { execFile, fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { DelegateRuntime } from "./adaptive-workflow.ts";
import { isToolInvocation, type ModelUsage, type TurnTools, toolError } from "./runtime-tools.ts";
import type { AgentRuntime } from "./session-manager.ts";

const PI_TOOLS = fileURLToPath(new URL("./pi-tools.mjs", import.meta.url));
const MAX_OUTPUT_BYTES = 1024 * 1024;
export const PI_RUNTIME_TIMEOUT_MS = 120_000;

export function createPiRuntime(piEntry: string, sessionDir: string, cwd: string): AgentRuntime {
	return (sessionId, message, systemContext, tools, onUsage) => runPi(piEntry, cwd, message, systemContext, {
		kind: "persistent",
		sessionId,
		sessionDir,
	}, tools, onUsage);
}

export function createPiPrompt(piEntry: string, cwd: string): (message: string, systemContext: string) => Promise<string> {
	return (message, systemContext) => runPi(piEntry, cwd, message, systemContext, { kind: "ephemeral" });
}

export function createPiDelegateRuntime(piEntry: string, cwd: string): DelegateRuntime {
	return ({ message, context, tools, usage, signal }) =>
		runPi(piEntry, cwd, message, context, { kind: "ephemeral" }, tools, usage, undefined, signal);
}

export type EvaluationModel = { provider: string; model: string };
export type EvaluationRuntime = (
	model: EvaluationModel, message: string, context: string, onUsage: (usage: ModelUsage) => void,
	tools?: TurnTools, signal?: AbortSignal,
) => Promise<string>;

export function createPiEvaluationRuntime(piEntry: string, cwd: string): EvaluationRuntime {
	return (model, message, context, onUsage, tools, signal) =>
		runPi(piEntry, cwd, message, context, { kind: "ephemeral" }, tools, onUsage, model, signal);
}

type SessionMode = { kind: "persistent"; sessionId: string; sessionDir: string } | { kind: "ephemeral" };

function runPi(
	piEntry: string,
	cwd: string,
	message: string,
	systemContext: string | undefined,
	session: SessionMode,
	tools?: TurnTools,
	onUsage?: (usage: ModelUsage) => void,
	model?: EvaluationModel,
	signal?: AbortSignal,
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
		...(tools === undefined ? ["--no-tools"] : ["--tools", tools.names.join(",")]),
		...(tools !== undefined || onUsage !== undefined ? ["--extension", PI_TOOLS] : []),
		"--no-extensions",
		"--no-mcp",
		"--no-skills",
		"--no-prompt-templates",
		"--no-context-files",
		...(model === undefined ? [] : ["--provider", model.provider, "--model", model.model]),
		...(systemContext === undefined ? [] : ["--append-system-prompt", systemContext]),
	];
	if (tools !== undefined || onUsage !== undefined) return runWithTools(piEntry, args, { cwd, env }, message, tools, onUsage, model, signal);
	return new Promise((resolve, reject) => {
		const child = execFile(
			process.execPath,
			[piEntry, ...args],
			{ cwd, env, timeout: PI_RUNTIME_TIMEOUT_MS },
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
	tools: TurnTools | undefined,
	onUsage: ((usage: ModelUsage) => void) | undefined,
	expectedModel: EvaluationModel | undefined,
	signal: AbortSignal | undefined,
): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = fork(piEntry, args, {
			...options,
			execArgv: [],
			stdio: ["pipe", "pipe", "ignore", "ipc"],
			signal: signal === undefined
				? AbortSignal.timeout(PI_RUNTIME_TIMEOUT_MS)
				: AbortSignal.any([signal, AbortSignal.timeout(PI_RUNTIME_TIMEOUT_MS)]),
		});
		const chunks: Buffer[] = [];
		let bytes = 0;
		let observedModel = false;
		let differentModel = false;
		let observedUsage = false;
		let toolIpcFailed = false;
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
			if (request !== null && typeof request === "object" && "kind" in request && request.kind === "model_usage") {
				if (expectedModel !== undefined) {
					observedModel = true;
					differentModel ||= !("provider" in request) || request.provider !== expectedModel.provider ||
						!("model" in request) || request.model !== expectedModel.model;
				}
				const usage = usageOf(request);
				if (usage !== undefined) {
					observedUsage = true;
					onUsage?.(usage);
				}
				return;
			}
			if (!isToolInvocation(request)) return;
			const result = tools?.names.includes(request.name)
				? tools.invoke(request.name, request.args).catch(() => {
					toolIpcFailed = true;
					return toolError("工具执行失败。");
				})
				: Promise.resolve(toolError("此任务未授权该工具。"));
			void result.then((output) => {
				if (!child.connected) {
					toolIpcFailed = true;
					return;
				}
				child.send({ kind: "tool_reply", id: request.id, output }, (error) => {
					if (error !== null) toolIpcFailed = true;
				});
			});
		});
		child.on("error", reject);
		child.once("close", (code) => {
			if (code !== 0) reject(new Error(`Pi exited with code ${code}.`));
			else if (expectedModel !== undefined && (!observedModel || differentModel)) reject(new Error("evaluation_model_not_confirmed"));
			else if (expectedModel !== undefined && !observedUsage) reject(new Error("evaluation_usage_not_recorded"));
			else if (toolIpcFailed) reject(new Error("evaluation_tool_ipc_failed"));
			else resolve(Buffer.concat(chunks).toString("utf8").trimEnd());
		});
		child.stdin?.on("error", reject).end(message);
	});
}

function usageOf(value: object): ModelUsage | undefined {
	if (!("tokens" in value) || typeof value.tokens !== "number" || !Number.isSafeInteger(value.tokens) || value.tokens <= 0) return undefined;
	const cost = "costUsd" in value && typeof value.costUsd === "number" && Number.isFinite(value.costUsd) && value.costUsd >= 0
		? value.costUsd
		: null;
	const billed = "billed" in value && value.billed === true;
	return {
		tokens: value.tokens,
		costUsd: cost === 0 && !billed ? null : cost,
		costSource: billed && cost !== null ? "provider" : cost !== null && cost > 0 ? "catalog" : "unavailable",
	};
}
