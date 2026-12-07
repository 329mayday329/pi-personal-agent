// Runs a multi-turn terminal chat with explicit task modes and scoped gateway tools.

import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TaskKind } from "./context-engine.ts";

const GATEWAY_URL = "http://127.0.0.1:8795";
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const TOKEN_PATH = resolve(REPOSITORY_ROOT, ".artifacts/personal-agent/gateway-token");
const DEFAULT_PROJECT_ID = "pi-personal-agent";

type TerminalMode = Extract<TaskKind, "conversation" | "repo-research" | "java-research" | "calendar">;
type TerminalCommand =
	| { kind: "empty" }
	| { kind: "exit" }
	| { kind: "help" }
	| { kind: "mode"; mode: TerminalMode }
	| { kind: "project"; projectId: string }
	| { kind: "approve" | "reject" }
	| { kind: "message"; message: string }
	| { kind: "invalid"; message: string };
type ApprovalStatus = "pending" | "approved" | "executing" | "completed" | "rejected" | "expired" | "uncertain" | "revoked";
type TerminalApproval = {
	id: string;
	status: ApprovalStatus;
	action: { draft: { title: string; start: string; end: string } };
};
type TurnResult = { kind: "reply"; reply: string } | { kind: "approval"; approval: TerminalApproval } | { kind: "error"; message: string };

async function main(): Promise<void> {
	const token = (await readFile(TOKEN_PATH, "utf8")).trim();
	const headers = { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" };
	let sessionId = await createSession(headers);
	let mode: TerminalMode = "repo-research";
	let projectId = DEFAULT_PROJECT_ID;
	let pendingApprovalId: string | undefined;
	const input = createInterface({ input: process.stdin, output: process.stdout });
	input.setPrompt("你 > ");
	process.stdout.write(`已连接 Personal Agent。模式：${mode}，项目：${projectId}。输入 /help 查看命令，/exit 退出。\n`);
	input.prompt();
	try {
		for await (const line of input) {
			const command = commandOf(line);
			switch (command.kind) {
				case "empty":
					input.prompt();
					continue;
				case "exit":
					return;
				case "help":
					process.stdout.write(helpText());
					input.prompt();
					continue;
				case "invalid":
					process.stdout.write(`${command.message}\n`);
					input.prompt();
					continue;
				case "mode":
					if (pendingApprovalId !== undefined) {
						process.stdout.write("请先用 /approve 或 /reject 处理待审批操作。\n");
					} else {
						mode = command.mode;
						process.stdout.write(`已切换模式：${mode}。\n`);
					}
					input.prompt();
					continue;
				case "project":
					if (pendingApprovalId !== undefined) {
						process.stdout.write("请先用 /approve 或 /reject 处理待审批操作。\n");
					} else {
						projectId = command.projectId;
						sessionId = await createSession(headers);
						process.stdout.write(`已切换项目：${projectId}。已创建新会话。\n`);
					}
					input.prompt();
					continue;
				case "approve":
				case "reject":
					if (pendingApprovalId === undefined) {
						process.stdout.write("当前没有待审批操作。\n");
					} else {
						const decided = await decideApproval(headers, pendingApprovalId, command.kind === "approve" ? "approve" : "reject");
						if (decided) pendingApprovalId = undefined;
					}
					input.prompt();
					continue;
				case "message":
					if (pendingApprovalId !== undefined) {
						process.stdout.write("请先用 /approve 或 /reject 处理待审批操作。\n");
						input.prompt();
						continue;
					}
					try {
						const result = await sendMessage(headers, sessionId, mode, projectId, command.message);
						switch (result.kind) {
							case "reply":
								process.stdout.write(`\nAgent > ${result.reply}\n\n`);
								break;
							case "approval":
								pendingApprovalId = result.approval.id;
								process.stdout.write(`\n待审批日程：${result.approval.action.draft.title}，${result.approval.action.draft.start} 至 ${result.approval.action.draft.end}（北京时间）。输入 /approve 确认或 /reject 拒绝。\n\n`);
								break;
							case "error":
								process.stdout.write(`\n请求失败：${result.message}\n\n`);
								break;
						}
					} catch (error) {
						process.stdout.write(`\n请求失败：${errorMessage(error)}\n\n`);
					}
					input.prompt();
					continue;
			}
		}
	} finally {
		input.close();
	}
}

function commandOf(line: string): TerminalCommand {
	const trimmed = line.trim();
	if (trimmed === "") return { kind: "empty" };
	if (!trimmed.startsWith("/")) return { kind: "message", message: trimmed };
	const [command, ...args] = trimmed.split(/\s+/);
	switch (command) {
		case "/exit": return args.length === 0 ? { kind: "exit" } : { kind: "invalid", message: "用法：/exit" };
		case "/help": return args.length === 0 ? { kind: "help" } : { kind: "invalid", message: "用法：/help" };
		case "/mode": {
			const mode = args.length === 1 ? terminalModeOf(args[0]) : undefined;
			return mode === undefined
				? { kind: "invalid", message: "用法：/mode chat|repo|java|calendar" }
				: { kind: "mode", mode };
		}
		case "/project":
			return args.length === 1 && args[0].length <= 512
				? { kind: "project", projectId: args[0] }
				: { kind: "invalid", message: "用法：/project <已配置的项目 ID>" };
		case "/approve": return args.length === 0 ? { kind: "approve" } : { kind: "invalid", message: "用法：/approve" };
		case "/reject": return args.length === 0 ? { kind: "reject" } : { kind: "invalid", message: "用法：/reject" };
		default: return { kind: "invalid", message: "未知命令。输入 /help 查看可用命令。" };
	}
}

function terminalModeOf(value: string): TerminalMode | undefined {
	switch (value) {
		case "chat": return "conversation";
		case "repo": return "repo-research";
		case "java": return "java-research";
		case "calendar": return "calendar";
		default: return undefined;
	}
}

function helpText(): string {
	return [
		"模式：/mode chat（无工作工具）| repo（授权仓库只读）| java（Java 源码只读）| calendar（审批后写入日历）\n",
		"项目：/project <已配置的项目 ID>（切换项目并创建新会话）\n",
		"审批：/approve 或 /reject。退出：/exit\n",
		"仓库模式只提供列目录、搜索和读取工具，不执行任意系统命令。\n",
	].join("");
}

async function createSession(headers: Record<string, string>): Promise<string> {
	const response = await fetch(`${GATEWAY_URL}/v1/sessions`, { method: "POST", headers, body: "{}" });
	if (!response.ok) throw new Error(await responseError(response));
	const { sessionId } = await response.json() as { sessionId: string };
	return sessionId;
}

async function sendMessage(
	headers: Record<string, string>, sessionId: string, mode: TerminalMode, projectId: string, message: string,
): Promise<TurnResult> {
	const projectScope = mode === "repo-research" || mode === "java-research" ? { projectId } : {};
	const response = await fetch(`${GATEWAY_URL}/v1/sessions/${encodeURIComponent(sessionId)}/messages`, {
		method: "POST",
		headers,
		body: JSON.stringify({ message, taskKind: mode, ...projectScope }),
	});
	if (response.status === 202) {
		const { approval } = await response.json() as { approval: TerminalApproval };
		return { kind: "approval", approval };
	}
	if (!response.ok) return { kind: "error", message: await responseError(response) };
	const { reply } = await response.json() as { reply: string };
	return { kind: "reply", reply };
}

async function decideApproval(
	headers: Record<string, string>, approvalId: string, decision: "approve" | "reject",
): Promise<boolean> {
	try {
		const response = await fetch(`${GATEWAY_URL}/v1/approvals/${encodeURIComponent(approvalId)}`, {
			method: "PUT", headers, body: JSON.stringify({ decision }),
		});
		if (!response.ok) {
			process.stdout.write(`审批失败：${await responseError(response)}\n`);
			return false;
		}
		const approval = await response.json() as TerminalApproval;
		if (decision === "reject") {
			process.stdout.write("已拒绝日程操作。\n");
			return true;
		}
		if (isTerminalApproval(approval.status)) {
			process.stdout.write(approvalStatusText(approval.status));
			return true;
		}
		for (let attempt = 0; attempt < 120; attempt++) {
			await sleep(500);
			const statusResponse = await fetch(`${GATEWAY_URL}/v1/approvals/${encodeURIComponent(approvalId)}`, { headers });
			if (!statusResponse.ok) {
				process.stdout.write(`已批准，查询执行结果失败：${await responseError(statusResponse)}\n`);
				return true;
			}
			const current = await statusResponse.json() as TerminalApproval;
			if (isTerminalApproval(current.status)) {
				process.stdout.write(approvalStatusText(current.status));
				return true;
			}
		}
		process.stdout.write("已批准，操作仍在执行；可在本地通知中查看结果。\n");
		return true;
	} catch (error) {
		process.stdout.write(`审批失败：${errorMessage(error)}\n`);
		return false;
	}
}

function isTerminalApproval(status: ApprovalStatus): boolean {
	return status === "completed" || status === "rejected" || status === "expired" || status === "uncertain" || status === "revoked";
}

function approvalStatusText(status: ApprovalStatus): string {
	switch (status) {
		case "completed": return "日程已写入日历。\n";
		case "rejected": return "日程操作已拒绝。\n";
		case "expired": return "审批已过期，日程未写入。\n";
		case "uncertain": return "日历返回结果不确定，请先检查日历后再重试。\n";
		case "revoked": return "日历连接不可用，日程未写入。\n";
		default: return "审批仍在处理中。\n";
	}
}

async function responseError(response: Response): Promise<string> {
	const { error } = await response.json() as { error?: string };
	switch (error) {
		case "unauthorized": return "网关令牌无效。";
		case "repository_not_configured": return "项目未授权给仓库研究。请将项目 ID 配置为网关的 --project-repository 参数。";
		case "project_mismatch": return "会话绑定了其他项目；请用 /project 切换并创建新会话。";
		case "session_busy": return "会话正在处理上一条消息，请稍后重试。";
		case "session_not_found": return "会话不存在。";
		case "turn_failed": return "本轮执行失败。请检查网关日志和 Pi 模型配置。";
		default: return `网关请求失败（HTTP ${response.status}${error === undefined ? "" : `，${error}`}）。`;
	}
}

function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	return String(error);
}

await main().catch((error: unknown) => {
	process.stderr.write(`终端聊天启动失败：${errorMessage(error)}\n`);
	process.exitCode = 1;
});
