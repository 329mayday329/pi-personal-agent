// Builds a turn's context and runs it through the session manager.

import { contextFor, type TaskKind } from "./context-engine.ts";
import type { MemoryEngine } from "./memory-engine.ts";
import type { SessionManager, SessionTurn } from "./session-manager.ts";
import type { JavaSources, ToolRouter } from "./tool-router.ts";

export type TurnInput = { message: string; taskKind: TaskKind; sourcePaths: string[] };
type SourceFailure = Exclude<JavaSources, { kind: "read" }> | { kind: "repository_not_configured" };
export type ExecuteTurn = (sessionId: string, turn: TurnInput) => Promise<SessionTurn | SourceFailure>;

export function createWorkflow(sessions: SessionManager, memory: MemoryEngine, tools?: ToolRouter): ExecuteTurn {
	return async (sessionId, turn) => {
		if (!sessions.has(sessionId)) return { kind: "missing" };
		const preferences = turn.taskKind === "java-research" ? memory.getJavaResearch() : null;
		let message = turn.message;
		if (turn.sourcePaths.length > 0) {
			if (tools === undefined) return { kind: "repository_not_configured" };
			const sources = await tools.readJavaSources(turn.sourcePaths);
			if (sources.kind !== "read") return sources;
			message += `\n\n附带的 Java 源码（文件路径和正文）\n${JSON.stringify(sources.files)}`;
		}
		return sessions.run(sessionId, message, contextFor(turn.taskKind, preferences));
	};
}
