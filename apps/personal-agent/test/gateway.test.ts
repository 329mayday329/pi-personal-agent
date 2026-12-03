// Exercises the HTTP gateway and the Pi process boundary without calling a model API.

import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/gateway.ts";
import { MemoryEngine } from "../src/memory-engine.ts";
import { createPiRuntime } from "../src/pi-runtime.ts";
import { SessionManager } from "../src/session-manager.ts";

const TOKEN = "gateway-test-token-with-enough-characters";

test("reuses the Pi session after reopening the gateway and isolates other sessions", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-test-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const runtime = createPiRuntime(fileURLToPath(new URL("./faux-pi.mjs", import.meta.url)), dir, dir);
	const open = () =>
		start(new SessionManager(join(dir, "index.sqlite"), runtime), new MemoryEngine(join(dir, "memory.sqlite")));
	const first = await open();
	let sessionId: string;
	try {
		const page = await fetch(first.base);
		assert.equal(page.status, 200);
		assert.match(await page.text(), /<form id="chat">/);
		assert.equal((await fetch(`${first.base}/chat.js`)).status, 200);
		const unauthorized = await fetch(`${first.base}/v1/sessions`, { method: "POST" });
		assert.equal(unauthorized.status, 401);
		const created = await post(first.base, "/v1/sessions");
		assert.equal(created.status, 201);
		({ sessionId } = (await created.json()) as { sessionId: string });
		const reply = await post(first.base, `/v1/sessions/${sessionId}/messages`, { message: "@first" });
		assert.deepEqual(await reply.json(), { reply: "@first" });
	} finally {
		await first.close();
	}
	const second = await open();
	try {
		const path = `/v1/sessions/${sessionId}/messages`;
		assert.equal((await post(second.base, path, { message: " " })).status, 400);
		assert.equal((await post(second.base, path, { message: "x".repeat(65_536) })).status, 413);
		const reply = await post(second.base, path, { message: "second" });
		assert.deepEqual(await reply.json(), { reply: "@first → second" });
		assert.equal((await post(second.base, "/v1/sessions/missing/messages", { message: "hello" })).status, 404);
		const created = await post(second.base, "/v1/sessions");
		const other = (await created.json()) as { sessionId: string };
		const otherReply = await post(second.base, `/v1/sessions/${other.sessionId}/messages`, { message: "other" });
		assert.deepEqual(await otherReply.json(), { reply: "other" });
	} finally {
		await second.close();
	}
});

test("rejects overlapping turns for one session and lets a failed turn release it", async () => {
	const gate = Promise.withResolvers<string>();
	const started = Promise.withResolvers<void>();
	const sessions = new SessionManager(":memory:", async (_sessionId, message) => {
		if (message === "next") return "ready";
		started.resolve();
		return gate.promise;
	});
	const running = await start(sessions);
	try {
		const path = `/v1/sessions/${sessions.create()}/messages`;
		const first = post(running.base, path, { message: "first" });
		await started.promise;
		assert.equal((await post(running.base, path, { message: "overlap" })).status, 409);
		gate.reject(new Error("provider unavailable"));
		assert.equal((await first).status, 502);
		const next = await post(running.base, path, { message: "next" });
		assert.deepEqual(await next.json(), { reply: "ready" });
	} finally {
		gate.resolve("");
		await running.close();
	}
});

test("uses persisted Java preferences only for Java research and stops loading them after deletion", async (context) => {
	const dir = await mkdtemp(join(tmpdir(), "personal-agent-profile-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	const runtime = createPiRuntime(fileURLToPath(new URL("./faux-pi.mjs", import.meta.url)), dir, dir);
	const sqlite = join(dir, "memory.sqlite");
	const preferences = { architectureFirst: true, traceCalls: true, conciseCode: true, interviewSummary: true };
	const saved = new MemoryEngine(sqlite);
	saved.setJavaResearch(preferences);
	saved.close();
	const sessions = new SessionManager(":memory:", runtime);
	const memory = new MemoryEngine(sqlite);
	const running = await start(sessions, memory);
	try {
		const profileUrl = `${running.base}/v1/preferences/java-research`;
		const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
		const loaded = await fetch(profileUrl, { headers });
		assert.deepEqual(await loaded.json(), { preferences });
		const invalid = await fetch(profileUrl, { method: "PUT", headers, body: JSON.stringify({ traceCalls: true }) });
		assert.equal(invalid.status, 400);
		const configured = await fetch(profileUrl, { method: "PUT", headers, body: JSON.stringify(preferences) });
		assert.equal(configured.status, 200);
		const route = `/v1/sessions/${sessions.create()}/messages`;
		const ordinary = await post(running.base, route, { message: "普通对话" });
		assert.deepEqual(await ordinary.json(), { reply: "普通对话" });
		const research = await post(running.base, route, { message: "分析项目", taskKind: "java-research" });
		const { reply } = (await research.json()) as { reply: string };
		assert.match(reply, /用户本轮的明确要求优先/);
		assert.match(reply, /1\. 先用.*架构.*2\. 沿源码.*调用链.*短代码片段.*面试总结/s);
		const deleted = await fetch(profileUrl, { method: "DELETE", headers });
		assert.deepEqual(await deleted.json(), { preferences: null });
		const next = await post(running.base, route, { message: "重新分析", taskKind: "java-research" });
		const nextResult = (await next.json()) as { reply: string };
		assert.match(nextResult.reply, /说明结论依赖的证据/);
		assert.doesNotMatch(nextResult.reply, /先用简短架构图|沿源码中的真实调用链|短代码片段|面试总结/);
	} finally {
		await running.close();
	}
});

async function start(sessions: SessionManager, memory = new MemoryEngine(":memory:")) {
	const server = createGateway(sessions, memory, TOKEN).listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	return {
		base: `http://127.0.0.1:${address.port}`,
		close: async () => {
			const closed = once(server, "close");
			server.close();
			await closed;
			sessions.close();
			memory.close();
		},
	};
}

function post(base: string, path: string, value?: { message: string; taskKind?: string }): Promise<Response> {
	return fetch(`${base}${path}`, {
		method: "POST",
		headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
		body: value === undefined ? undefined : JSON.stringify(value),
	});
}
