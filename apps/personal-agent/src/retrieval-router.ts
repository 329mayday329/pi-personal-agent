// Chooses a local memory retrieval depth from the task and explicit request wording.

import type { TaskKind } from "./context-engine.ts";

export type RetrievalLevel = "L0" | "L1" | "L2" | "L3";
export type RetrievalScope = "task" | "project" | "all";
export type RetrievalRoute = {
	level: RetrievalLevel;
	reason: "unnecessary" | "profile_reference" | "task_default" | "historical_reference" | "cross_project_reference" | "daily_interest";
	scope: RetrievalScope;
	candidateLimit: number;
	mmrLambda: number;
	memoryKind?: "profile";
};

const PROFILE_REFERENCE = /偏好|习惯|按我|我的设置|profile|preference|兴趣|关注主题|安排.{0,8}下一步|整理.{0,8}下一份.{0,8}进展|my preferences?/i;
const HISTORY_REFERENCE = /上次|之前|昨天|前几天|继续|接着|记得|记忆|历史|追溯|过去|再.{0,4}处理一次|可复用|复用步骤|last time|previous|yesterday|continue|resume|history|remember/i;
const CROSS_PROJECT_REFERENCE = /跨.{0,3}(项目|仓库)|多(?:个)?(?:项目|仓库)|其他(?:项目|仓库)|cross[- ]project|multiple (?:projects|repositories|repos)|across (?:projects|repositories|repos)/i;
const FAST_CANDIDATE_LIMIT = 20;
const DEEP_CANDIDATE_LIMIT = 60;

/** Routes a task to the shallowest retrieval depth justified by its kind, request and Profile. */
export function routeMemoryRetrieval(
	taskKind: TaskKind, message: string, projectId?: string, defaultDepth?: "L2" | "L3",
): RetrievalRoute {
	if (CROSS_PROJECT_REFERENCE.test(message)) return route("L3", "cross_project_reference", "all");
	if (HISTORY_REFERENCE.test(message)) {
		return route("L3", "historical_reference", projectId === undefined ? "all" : "project");
	}
	switch (taskKind) {
		case "conversation":
		case "calendar":
			return PROFILE_REFERENCE.test(message)
				? route("L1", "profile_reference", "task", "profile")
				: route("L0", "unnecessary", "task");
		case "daily-intelligence":
			return route("L1", "daily_interest", "task", "profile");
		case "java-research":
		case "repo-research":
		case "repo-coding":
			return defaultDepth === "L3"
				? route("L3", "task_default", "project")
				: route("L2", "task_default", "task");
	}
}

function route(
	level: RetrievalLevel, reason: RetrievalRoute["reason"], scope: RetrievalScope, memoryKind?: "profile",
): RetrievalRoute {
	return {
		level, reason, scope,
		candidateLimit: level === "L0" ? 0 : level === "L1" ? FAST_CANDIDATE_LIMIT : DEEP_CANDIDATE_LIMIT,
		mmrLambda: level === "L1" ? 1 : 0.5,
		...(memoryKind === undefined ? {} : { memoryKind }),
	};
}
