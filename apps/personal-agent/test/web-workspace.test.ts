// Exercises the local browser session, status, and saved conversation routes.

import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { DailyIntelligenceStore } from "../src/daily-intelligence-store.ts";
import { EventInbox } from "../src/event-inbox.ts";
import { EvolutionEngine } from "../src/evolution-engine.ts";
import { createGateway } from "../src/gateway.ts";
import { MemoryEngine } from "../src/memory-engine.ts";
import { Scheduler } from "../src/scheduler.ts";
import { SessionManager } from "../src/session-manager.ts";
import { TrajectoryStore } from "../src/trajectory-store.ts";

test("pairs a same-origin browser and uses its cookie to show saved conversations", async (context) => {
	const token = "web-workspace-test-token-with-enough-characters";
	const sessions = new SessionManager(":memory:", async (_id, message) => `Reply to ${message}`);
	const memory = new MemoryEngine(":memory:");
	const inbox = new EventInbox(":memory:");
	const scheduler = new Scheduler(":memory:", inbox);
	const trajectories = new TrajectoryStore(":memory:");
	const evolution = new EvolutionEngine(":memory:", trajectories);
	const dailyIntelligenceStore = new DailyIntelligenceStore(":memory:");
	const scheduled = scheduler.ensureDailyIntelligence(Date.now());
	const server = createGateway({
		sessions, memory, inbox, scheduler, trajectories, evolution, dailyIntelligenceStore,
		execute: async (id, input) => ({ ...await sessions.run(id, input.message), traceId: "test-turn" }),
	}, token).listen(0, "127.0.0.1");
	await once(server, "listening");
	context.after(async () => {
		const closed = once(server, "close");
		server.close();
		await closed;
		for (const store of [sessions, memory, scheduler, inbox, trajectories, evolution, dailyIntelligenceStore]) store.close();
	});
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const bearer = { authorization: `Bearer ${token}` };
	const connect = (origin: string, headers = bearer) => fetch(`${base}/v1/web-connect`, { method: "POST", headers: { ...headers, origin } });

	assert.equal((await fetch(`${base}/v1/status`)).status, 401);
	assert.equal((await connect("http://localhost:55555")).status, 401);
	assert.equal((await connect(base, { authorization: "Bearer wrong" })).status, 401);
	const paired = await connect(base);
	assert.equal(paired.status, 200);
	const cookie = paired.headers.get("set-cookie");
	assert.ok(cookie);
	assert.match(cookie, /HttpOnly; SameSite=Strict; Path=\/v1/);
	assert.ok(!cookie.includes(token));
	const browser = { cookie: cookie.split(";")[0] };
	const agent = await fetch(`${base}/v1/status`, { headers: browser });
	assert.equal(agent.status, 200);
	assert.deepEqual(await agent.json(), {
		working: false, pendingApprovals: 0, nextDailyAt: scheduled.dueAt, lastDailyEventId: null, lastDailyStatus: null,
	});
	assert.equal((await fetch(`${base}/v1/sessions`, { method: "POST", headers: { ...browser, origin: "http://localhost:55555" } })).status, 401);
	const headers = { ...browser, origin: base, "content-type": "application/json" };
	const created = await fetch(`${base}/v1/sessions`, { method: "POST", headers });
	assert.equal(created.status, 201);
	const { sessionId } = await created.json() as { sessionId: string };
	const message = await fetch(`${base}/v1/sessions/${sessionId}/messages`, {
		method: "POST", headers, body: JSON.stringify({ message: "Review today's report" }),
	});
	assert.equal(message.status, 200);
	const conversations = await fetch(`${base}/v1/web-conversations`, { headers: browser });
	assert.deepEqual(await conversations.json(), { conversations: [{ id: sessionId, title: "Review today's report" }] });
	const saved = await fetch(`${base}/v1/web-conversations/${sessionId}`, { headers: browser });
	assert.deepEqual(await saved.json(), { turns: [{ prompt: "Review today's report", reply: "Reply to Review today's report" }] });
	const disconnected = await fetch(`${base}/v1/web-connect`, { method: "DELETE", headers });
	assert.match(disconnected.headers.get("set-cookie") ?? "", /Max-Age=0/);
});
