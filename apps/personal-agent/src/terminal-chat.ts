// Runs a multi-turn terminal chat against the local Personal Agent gateway.

import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const GATEWAY_URL = "http://127.0.0.1:8795";
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const TOKEN_PATH = resolve(REPOSITORY_ROOT, ".artifacts/personal-agent/gateway-token");

async function main(): Promise<void> {
	const token = (await readFile(TOKEN_PATH, "utf8")).trim();
	const headers = { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" };
	const sessionResponse = await fetch(`${GATEWAY_URL}/v1/sessions`, {
		method: "POST",
		headers,
		body: "{}",
	});
	if (!sessionResponse.ok) throw new Error(gatewayError(sessionResponse.status));
	const { sessionId } = await sessionResponse.json() as { sessionId: string };
	const input = createInterface({ input: process.stdin, output: process.stdout });
	input.setPrompt("你 > ");
	process.stdout.write(`已连接 Personal Agent。输入 /exit 结束本次对话。\n`);
	input.prompt();
	try {
		for await (const line of input) {
			const message = line.trim();
			if (message === "/exit") break;
			if (message === "") {
				input.prompt();
				continue;
			}
			try {
				const response = await fetch(`${GATEWAY_URL}/v1/sessions/${encodeURIComponent(sessionId)}/messages`, {
					method: "POST",
					headers,
					body: JSON.stringify({ message }),
				});
				if (response.status === 202) {
					await response.json() as { approval: unknown };
					process.stdout.write("\nAgent > 这项操作需要审批，请在 Web 页面查看审批请求。\n\n");
				} else if (!response.ok) {
					process.stdout.write(`\n请求失败：${gatewayError(response.status)}\n\n`);
				} else {
					const { reply } = await response.json() as { reply: string };
					process.stdout.write(`\nAgent > ${reply}\n\n`);
				}
			} catch (error) {
				process.stdout.write(`\n请求失败：${errorMessage(error)}\n\n`);
			}
			input.prompt();
		}
	} finally {
		input.close();
	}
}

function gatewayError(status: number): string {
	switch (status) {
		case 401: return "网关令牌无效。";
		case 404: return "会话不存在。";
		case 409: return "会话正在处理上一条消息，请稍后重试。";
		default: return `网关返回 HTTP ${status}。`;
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
