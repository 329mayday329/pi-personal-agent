// Starts the single-process Personal Agent gateway on loopback.

import { once } from "node:events";
import { mkdir, realpath, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { EventInbox } from "./event-inbox.ts";
import { EvolutionEngine } from "./evolution-engine.ts";
import { createGateway } from "./gateway.ts";
import { MemoryEngine } from "./memory-engine.ts";
import { createPiRuntime } from "./pi-runtime.ts";
import { Scheduler } from "./scheduler.ts";
import { SessionManager } from "./session-manager.ts";
import { ToolRouter } from "./tool-router.ts";
import { TrajectoryStore } from "./trajectory-store.ts";
import { startWorker } from "./worker.ts";
import { createWorkflow } from "./workflow-manager.ts";

const { values } = parseArgs({
	options: {
		"pi-entry": { type: "string" },
		"data-dir": { type: "string", default: ".artifacts/personal-agent" },
		port: { type: "string", default: "8795" },
		repository: { type: "string" },
	},
});

const token = process.env.PERSONAL_AGENT_TOKEN;
const port = Number(values.port);
if (!token || token.length < 32 || !values["pi-entry"] || !/^\d{1,5}$/.test(values.port) || port > 65_535) {
	throw new Error(
		"Set PERSONAL_AGENT_TOKEN (at least 32 characters) and pass --pi-entry <path> [--data-dir <path>] [--port <0–65535>].",
	);
}

const dataDir = resolve(values["data-dir"]);
const sessionDir = join(dataDir, "pi-sessions");
const repository = values.repository === undefined ? undefined : await realpath(values.repository);
if (repository !== undefined && !(await stat(repository)).isDirectory()) throw new Error("--repository requires a directory");
await mkdir(sessionDir, { recursive: true, mode: 0o700 });
const sessions = new SessionManager(
	join(dataDir, "sessions.sqlite"),
	createPiRuntime(resolve(values["pi-entry"]), sessionDir, process.cwd()),
);
const memory = new MemoryEngine(join(dataDir, "memory.sqlite"));
const inbox = new EventInbox(join(dataDir, "inbox.sqlite"));
const scheduler = new Scheduler(join(dataDir, "timers.sqlite"), inbox);
const trajectories = new TrajectoryStore(join(dataDir, "trajectories.sqlite"));
const evolution = new EvolutionEngine(join(dataDir, "evolution.sqlite"), trajectories);
const execute = createWorkflow(
	sessions,
	memory,
	trajectories,
	evolution,
	repository === undefined ? undefined : new ToolRouter(repository),
);
const server = createGateway({ sessions, memory, inbox, scheduler, trajectories, evolution, execute }, token);
const listening = once(server, "listening");
server.listen(port, "127.0.0.1");
await listening;
const closed = once(server, "close");
const worker = startWorker(inbox, execute);
const timer = setInterval(() => scheduler.tick(Date.now()), 1000);
console.log("Personal Agent gateway listening", server.address());
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => server.close());
try {
	await Promise.race([closed, worker.done]);
} finally {
	clearInterval(timer);
	if (server.listening) server.close();
	try {
		await Promise.all([closed, worker.close()]);
	} finally {
		evolution.close();
		trajectories.close();
		scheduler.close();
		inbox.close();
		sessions.close();
		memory.close();
	}
}
