// Validates owner-edited Profile scopes and configurations at the HTTP boundary.

import { CALENDAR_REQUEST } from "./calendar-action.ts";
import { type HarnessProfileConfig, OWNER_PROFILE_ID, type ProfileScope } from "./harness-profile.ts";
import {
	CODING_DIFF, CODING_PATCH_APPLY, CODING_PATCH_PREVIEW, CODING_STATUS, CODING_TEST_REQUEST, CODING_TEST_STATUS,
	JAVA_READ, JAVA_SEARCH, REPO_READ, REPO_SEARCH,
} from "./runtime-tools.ts";

type Check = (value: unknown) => boolean;
type Schema = { [key: string]: Schema | Check };
const bool = (value: unknown) => typeof value === "boolean";
const oneOf = (...values: string[]): Check => (value) => typeof value === "string" && values.includes(value);
const integer = (min: number, max: number): Check =>
	(value) => typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const uniqueList = (element: Check): Check => (value) =>
	Array.isArray(value) && value.length <= 8 && new Set(value).size === value.length && value.every(element);
const tool = oneOf(JAVA_READ, JAVA_SEARCH, REPO_READ, REPO_SEARCH, CALENDAR_REQUEST,
	CODING_STATUS, CODING_DIFF, CODING_PATCH_PREVIEW, CODING_PATCH_APPLY, CODING_TEST_REQUEST, CODING_TEST_STATUS);
const detail = oneOf("concise", "balanced", "detailed");
const CONFIG: Schema = {
	context: {
		evidenceOrder: uniqueList(oneOf("architecture", "call-chain", "source-files")),
		codeDetail: detail, memoryRanking: oneOf("source-first"), memoryLimit: integer(0, 6),
	},
	planning: {
		mode: oneOf("direct", "guided", "adaptive"), maxTasks: integer(1, 12), maxReplans: integer(0, 2),
		javaResearch: { architectureFirst: bool, traceCalls: bool },
	},
	toolRouting: { preferredTools: uniqueList(tool), allowedTools: uniqueList(tool), maxCalls: integer(0, 100) },
	workflow: { execution: oneOf("serial", "parallel"), maxParallel: integer(1, 4) },
	interaction: { responseDetail: detail, format: oneOf("plain", "bullets", "sections"), javaResearch: { conciseCode: bool, interviewSummary: bool } },
};

export function profileScopeOf(value: unknown): ProfileScope | undefined {
	if (value === null || typeof value !== "object" || !("kind" in value)) return undefined;
	switch (value.kind) {
		case "global": return { kind: "global" };
		case "user": return { kind: "user", userId: OWNER_PROFILE_ID };
		case "task":
			if ("taskKind" in value && (value.taskKind === "conversation" || value.taskKind === "java-research" || value.taskKind === "calendar" ||
				value.taskKind === "daily-intelligence" || value.taskKind === "repo-research" || value.taskKind === "repo-coding")) return { kind: "task", taskKind: value.taskKind };
			return undefined;
		case "project":
			if ("projectId" in value && typeof value.projectId === "string" && value.projectId.length <= 512 && value.projectId.trim() !== "") {
				return { kind: "project", projectId: value.projectId.trim() };
			}
			return undefined;
		case "project-task":
			if ("projectId" in value && typeof value.projectId === "string" && value.projectId.length <= 512 && value.projectId.trim() !== "" &&
				"taskKind" in value && value.taskKind === "repo-research") {
				return { kind: "project-task", projectId: value.projectId.trim(), taskKind: value.taskKind };
			}
	}
	return undefined;
}

export function profileConfigOf(value: unknown): HarnessProfileConfig | undefined {
	return matches(value, CONFIG) ? value as HarnessProfileConfig : undefined;
}

function matches(value: unknown, schema: Schema): boolean {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		Object.entries(value).every(([key, entry]) => {
			if (!Object.hasOwn(schema, key)) return false;
			const rule = schema[key];
			return typeof rule === "function" ? rule(entry) : matches(entry, rule);
		});
}
