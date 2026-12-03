// Starts the single-process Personal Agent gateway on loopback.

import { mkdir } from "node:fs/promises";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createGateway } from "./gateway.ts";
import { MemoryEngine } from "./memory-engine.ts";
import { createPiRuntime } from "./pi-runtime.ts";
import { SessionManager } from "./session-manager.ts";

const { values } = parseArgs({
	options: {
		"pi-entry": { type: "string" },
		"data-dir": { type: "string", default: ".artifacts/personal-agent" },
		port: { type: "string", default: "8795" },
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
await mkdir(sessionDir, { recursive: true, mode: 0o700 });
const sessions = new SessionManager(
	join(dataDir, "sessions.sqlite"),
	createPiRuntime(resolve(values["pi-entry"]), sessionDir, process.cwd()),
);
const memory = new MemoryEngine(join(dataDir, "memory.sqlite"));
const server = createGateway(sessions, memory, token);
server.on("close", () => {
	sessions.close();
	memory.close();
});
const listening = once(server, "listening");
server.listen(port, "127.0.0.1");
await listening;
console.log("Personal Agent gateway listening", server.address());
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => server.close());
