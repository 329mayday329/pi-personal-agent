// Authenticated loopback HTTP routes for creating sessions and sending a text turn.

import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { SessionManager } from "./session-manager.ts";

const MAX_REQUEST_BYTES = 64 * 1024;

export function createGateway(sessions: SessionManager, token: string): Server {
	const expected = createHash("sha256").update(`Bearer ${token}`).digest();
	return createServer(async (request, response) => {
		const supplied = createHash("sha256").update(request.headers.authorization ?? "").digest();
		if (!timingSafeEqual(supplied, expected)) return json(response, 401, { error: "unauthorized" });
		try {
			if (request.method === "POST" && request.url === "/v1/sessions") {
				return json(response, 201, { sessionId: sessions.create() });
			}
			const [, sessionId] = /^\/v1\/sessions\/([^/]+)\/messages$/.exec(request.url ?? "") ?? [];
			if (request.method !== "POST" || sessionId === undefined) return json(response, 404, { error: "not_found" });
			const input = await messageOf(request);
			if (input.kind === "too_large") return json(response, 413, { error: "message_too_large" });
			if (input.kind === "invalid") return json(response, 400, { error: "invalid_message" });
			const result = await sessions.run(sessionId, input.message);
			switch (result.kind) {
				case "completed":
					return json(response, 200, { reply: result.reply });
				case "missing":
					return json(response, 404, { error: "session_not_found" });
				case "busy":
					return json(response, 409, { error: "session_busy" });
			}
		} catch {
			json(response, 502, { error: "turn_failed" });
		}
	});
}

type MessageInput = { kind: "message"; message: string } | { kind: "invalid" } | { kind: "too_large" };

async function messageOf(request: IncomingMessage): Promise<MessageInput> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request.iterator({ destroyOnReturn: false })) {
		size += chunk.length;
		if (size > MAX_REQUEST_BYTES) {
			request.resume();
			return { kind: "too_large" };
		}
		chunks.push(chunk);
	}
	try {
		const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		if (
			value !== null &&
			typeof value === "object" &&
			"message" in value &&
			typeof value.message === "string" &&
			value.message.trim() !== ""
		) {
			return { kind: "message", message: value.message };
		}
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
	}
	return { kind: "invalid" };
}

function json(response: ServerResponse, status: number, value: object): void {
	response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
	response.end(JSON.stringify(value));
}
