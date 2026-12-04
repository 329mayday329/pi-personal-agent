// Owns session IDs and serializes turns for each session on the local gateway.

import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { TurnTools } from "./runtime-tools.ts";

export type AgentRuntime = (sessionId: string, message: string, systemContext?: string, tools?: TurnTools) => Promise<string>;

export type SessionTurn = { kind: "completed"; reply: string } | { kind: "missing" } | { kind: "busy" };

export class SessionManager {
	readonly #db: DatabaseSync;
	readonly #active = new Set<string>();
	readonly #runtime: AgentRuntime;

	constructor(databasePath: string, runtime: AgentRuntime) {
		this.#db = new DatabaseSync(databasePath);
		this.#db.exec("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY)");
		this.#runtime = runtime;
	}

	create(): string {
		const id = randomUUID();
		this.#db.prepare("INSERT INTO sessions (id) VALUES (?)").run(id);
		return id;
	}

	has(sessionId: string): boolean {
		return this.#db.prepare("SELECT id FROM sessions WHERE id = ?").get(sessionId) !== undefined;
	}

	async run(sessionId: string, message: string, systemContext?: string, tools?: TurnTools): Promise<SessionTurn> {
		if (!this.has(sessionId)) return { kind: "missing" };
		if (this.#active.has(sessionId)) return { kind: "busy" };
		this.#active.add(sessionId);
		try {
			return { kind: "completed", reply: await this.#runtime(sessionId, message, systemContext, tools) };
		} finally {
			this.#active.delete(sessionId);
		}
	}

	close(): void {
		this.#db.close();
	}
}
