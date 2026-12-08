// Owns session IDs and serializes turns for each session on the local gateway.

import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { ModelUsage, TurnTools } from "./runtime-tools.ts";

export type AgentRuntime = (
	sessionId: string, message: string, systemContext?: string, tools?: TurnTools, onUsage?: (usage: ModelUsage) => void,
) => Promise<string>;
type SessionInvocation = (message: string, systemContext?: string, tools?: TurnTools, onUsage?: (usage: ModelUsage) => void) => Promise<string>;

export type SessionTurn = { kind: "completed"; reply: string } | { kind: "missing" } | { kind: "busy" };
type ProjectScope =
	| { kind: "scoped"; projectId: string | undefined }
	| { kind: "project_mismatch" }
	| { kind: "busy" }
	| { kind: "missing" };

export class SessionManager {
	readonly #db: DatabaseSync;
	readonly #active = new Set<string>();
	readonly #runtime: AgentRuntime;

	constructor(databasePath: string, runtime: AgentRuntime) {
		this.#db = new DatabaseSync(databasePath);
		this.#db.exec("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY)");
		this.#db.exec("CREATE TABLE IF NOT EXISTS session_projects (session_id TEXT PRIMARY KEY REFERENCES sessions(id), project_id TEXT NOT NULL)");
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS web_turns (session_id TEXT NOT NULL REFERENCES sessions(id), prompt TEXT NOT NULL, reply TEXT NOT NULL);
			CREATE INDEX IF NOT EXISTS web_turns_session ON web_turns(session_id);
		`);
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

	isWorking(): boolean {
		return this.#active.size !== 0;
	}

	recordWebTurn(sessionId: string, prompt: string, reply: string): void {
		this.#db.prepare("INSERT INTO web_turns (session_id, prompt, reply) VALUES (?, ?, ?)").run(sessionId, prompt, reply);
	}

	webConversations(): { id: string; title: string }[] {
		return this.#db.prepare(`
			SELECT first.session_id AS id, substr(first.prompt, 1, 72) AS title FROM web_turns AS first JOIN (
				SELECT min(rowid) AS first_turn, max(rowid) AS last_turn FROM web_turns GROUP BY session_id ORDER BY last_turn DESC LIMIT 50
			) AS recent ON first.rowid = recent.first_turn ORDER BY recent.last_turn DESC
		`).all() as { id: string; title: string }[];
	}

	webTurns(sessionId: string): { prompt: string; reply: string }[] {
		return this.#db.prepare(`
			SELECT prompt, reply FROM (SELECT rowid, prompt, reply FROM web_turns WHERE session_id = ? ORDER BY rowid DESC LIMIT 100)
			ORDER BY rowid
		`).all(sessionId) as { prompt: string; reply: string }[];
	}

	projectFor(sessionId: string, requested: string | undefined): ProjectScope {
		if (!this.has(sessionId)) return { kind: "missing" };
		if (this.#active.has(sessionId)) return { kind: "busy" };
		const assignment = this.#db.prepare("SELECT project_id FROM session_projects WHERE session_id = ?")
			.get(sessionId) as { project_id: string } | undefined;
		if (assignment !== undefined) {
			return requested === undefined || requested === assignment.project_id
				? { kind: "scoped", projectId: assignment.project_id }
				: { kind: "project_mismatch" };
		}
		if (requested !== undefined) {
			this.#db.prepare("INSERT INTO session_projects (session_id, project_id) VALUES (?, ?)").run(sessionId, requested);
		}
		return { kind: "scoped", projectId: requested };
	}

	async run(
		sessionId: string, message: string, systemContext?: string, tools?: TurnTools, onUsage?: (usage: ModelUsage) => void,
	): Promise<SessionTurn> {
		return this.runExclusive(sessionId, (invoke) => invoke(message, systemContext, tools, onUsage));
	}

	async runExclusive(sessionId: string, workflow: (invoke: SessionInvocation) => Promise<string>): Promise<SessionTurn> {
		if (!this.has(sessionId)) return { kind: "missing" };
		if (this.#active.has(sessionId)) return { kind: "busy" };
		this.#active.add(sessionId);
		try {
			const reply = await workflow((message, systemContext, tools, onUsage) => this.#runtime(sessionId, message, systemContext, tools, onUsage));
			return { kind: "completed", reply };
		} finally {
			this.#active.delete(sessionId);
		}
	}

	close(): void {
		this.#db.close();
	}
}
