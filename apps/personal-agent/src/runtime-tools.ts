// Defines the private tool bridge between the Pi extension and the gateway.

export const JAVA_SEARCH = "personal_java_search";
export const JAVA_READ = "personal_java_read";
export const REPO_SEARCH = "personal_repo_search";
export const REPO_READ = "personal_repo_read";
export const REPO_LIST = "personal_repo_list";
export const CODING_STATUS = "personal_coding_status";
export const CODING_DIFF = "personal_coding_diff";
export const CODING_PATCH_PREVIEW = "personal_patch_preview";
export const CODING_PATCH_APPLY = "personal_patch_apply";
export const CODING_TEST_REQUEST = "personal_test_request";
export const CODING_TEST_STATUS = "personal_test_status";
export const MEMORY_SEARCH = "personal_memory_search";
export const MEMORY_READ = "personal_memory_read";

export type ToolOutput = { text: string; isError?: true };
export type ToolInvocation = { kind: "invoke"; id: number; name: string; args: unknown };
export type TurnTools = {
	names: readonly string[];
	invoke(name: string, args: unknown, traceParent?: number): Promise<ToolOutput>;
};

export type ToolTrace = {
	name: string;
	outcome: "completed" | "failed";
	elapsedMs: number;
};

export type ModelUsage = { tokens: number; costUsd: number | null; costSource: "provider" | "catalog" | "unavailable" };

export function toolError(text: string): ToolOutput {
	return { text, isError: true };
}

export function isToolInvocation(value: unknown): value is ToolInvocation {
	return value !== null && typeof value === "object" &&
		"kind" in value && value.kind === "invoke" &&
		"id" in value && typeof value.id === "number" && Number.isSafeInteger(value.id) &&
		"name" in value && typeof value.name === "string" && "args" in value;
}
