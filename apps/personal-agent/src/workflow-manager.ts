// Builds a turn's context and runs it through the session manager.

import { contextFor, type TaskKind } from "./context-engine.ts";
import type { EvolutionEngine } from "./evolution-engine.ts";
import { javaResearchFromConfig } from "./harness-profile.ts";
import type { JavaResearchPreferences, MemoryEngine } from "./memory-engine.ts";
import type { SessionManager, SessionTurn } from "./session-manager.ts";
import type { JavaSources, ToolRouter } from "./tool-router.ts";
import type { TrajectoryStore } from "./trajectory-store.ts";

export type TurnInput = { message: string; taskKind: TaskKind; sourcePaths: string[]; projectId?: string; notify?: boolean };
type SourceFailure = Exclude<JavaSources, { kind: "read" }> | { kind: "repository_not_configured" };
type TurnResult = SessionTurn | SourceFailure;
export type ExecuteTurn = (sessionId: string, turn: TurnInput, eventId?: string) => Promise<TurnResult & { traceId: string }>;

export function createWorkflow(
	sessions: SessionManager,
	memory: MemoryEngine,
	trajectories: TrajectoryStore,
	evolution: EvolutionEngine,
	tools?: ToolRouter,
): ExecuteTurn {
	return async (sessionId, turn, eventId) => {
		const startedAt = Date.now();
		const explicit = turn.taskKind === "java-research" ? memory.getJavaResearch() : null;
		const profileSnapshot = evolution.resolve(turn.taskKind, explicit, turn.projectId, startedAt);
		const preferences = turn.taskKind === "java-research" ? javaResearchFromConfig(profileSnapshot.config) : null;
		const taskProfile = profileSnapshot.profileVersions.find(
			(reference) => reference.scope.kind === "task" && reference.scope.taskKind === turn.taskKind,
		);
		const record = (outcome: string) =>
			trajectories.record({
				sessionId,
				eventId,
				taskKind: turn.taskKind,
				preferences,
				profileVersion: taskProfile?.version,
				profileSnapshot,
				sourceCount: turn.sourcePaths.length,
				startedAt,
				elapsedMs: Date.now() - startedAt,
				outcome,
			});
		let result: TurnResult;
		try {
			result = await executeTurn(sessions, tools, preferences, sessionId, turn);
		} catch (error) {
			record("turn_failed");
			throw error;
		}
		return { ...result, traceId: record(result.kind) };
	};
}

async function executeTurn(
	sessions: SessionManager,
	tools: ToolRouter | undefined,
	preferences: JavaResearchPreferences | null,
	sessionId: string,
	turn: TurnInput,
): Promise<TurnResult> {
	if (!sessions.has(sessionId)) return { kind: "missing" };
	let message = turn.message;
	if (turn.sourcePaths.length > 0) {
		if (tools === undefined) return { kind: "repository_not_configured" };
		const sources = await tools.readJavaSources(turn.sourcePaths);
		if (sources.kind !== "read") return sources;
		message += `\n\n附带的 Java 源码（文件路径和正文）\n${JSON.stringify(sources.files)}`;
	}
	return sessions.run(sessionId, message, contextFor(turn.taskKind, preferences));
}
