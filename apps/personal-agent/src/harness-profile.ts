// Defines the versioned strategy data shared by task execution and evolution.

export type JavaResearchPreferences = {
	architectureFirst: boolean;
	traceCalls: boolean;
	conciseCode: boolean;
	interviewSummary: boolean;
};

export type MemoryRanking = "source-first";
export const DEFAULT_MEMORY_TOKEN_BUDGET = 3_000;
export const OWNER_PROFILE_ID = "local-owner";

export type ProfileScope =
	| { kind: "global" }
	| { kind: "user"; userId: string }
	| { kind: "task"; taskKind: string }
	| { kind: "project"; projectId: string }
	| { kind: "project-task"; projectId: string; taskKind: string };

export type ProfileReference = {
	profileId: string;
	version: number;
	scope: ProfileScope;
};

export type HarnessProfileConfig = {
	context?: {
		evidenceOrder?: ("architecture" | "call-chain" | "source-files")[];
		codeDetail?: "concise" | "balanced" | "detailed";
		memoryRanking?: MemoryRanking;
		memoryLimit?: number;
		memoryTokenBudget?: number;
		retrievalDepth?: "L2" | "L3";
		maxInputTokens?: number;
		maxOutputTokens?: number;
		safetyMargin?: number;
		phaseAware?: boolean;
		compressionSoftThreshold?: number;
		compressionHardThreshold?: number;
	};
	planning?: {
		mode?: "direct" | "guided" | "adaptive";
		maxTasks?: number;
		maxReplans?: number;
		javaResearch?: Partial<Pick<JavaResearchPreferences, "architectureFirst" | "traceCalls">>;
	};
	toolRouting?: {
		preferredTools?: string[];
		allowedTools?: string[];
		maxCalls?: number;
	};
	workflow?: {
		execution?: "serial" | "parallel";
		maxParallel?: number;
	};
	interaction?: {
		responseDetail?: "concise" | "balanced" | "detailed";
		format?: "plain" | "bullets" | "sections";
		javaResearch?: Partial<Pick<JavaResearchPreferences, "conciseCode" | "interviewSummary">>;
	};
	memory?: {
		retrievalPriority?: ("user-preferences" | "project-facts" | "trajectory")[];
	};
};

export type HarnessProfileVersion = {
	profileId: string;
	version: number;
	schemaVersion: 1;
	scope: ProfileScope;
	parentVersions: ProfileReference[];
	config: HarnessProfileConfig;
	provenance: {
		source: "default" | "user" | "evolution";
		trajectoryIds?: string[];
		evaluationRunId?: string;
	};
	createdAt: number;
};

export type ProfileCandidateStatus = "proposed" | "approved" | "rejected";

export type HarnessProfileSnapshot = {
	taskKind: string;
	projectId?: string;
	profileVersions: ProfileReference[];
	config: HarnessProfileConfig;
	capturedAt: number;
};

export function configForJavaResearch(preferences: JavaResearchPreferences): HarnessProfileConfig {
	return {
		planning: {
			javaResearch: {
				architectureFirst: preferences.architectureFirst,
				traceCalls: preferences.traceCalls,
			},
		},
		interaction: {
			javaResearch: {
				conciseCode: preferences.conciseCode,
				interviewSummary: preferences.interviewSummary,
			},
		},
	};
}

export function javaResearchFromConfig(config: HarnessProfileConfig): JavaResearchPreferences {
	return {
		architectureFirst: config.planning?.javaResearch?.architectureFirst ?? false,
		traceCalls: config.planning?.javaResearch?.traceCalls ?? false,
		conciseCode: config.interaction?.javaResearch?.conciseCode ?? false,
		interviewSummary: config.interaction?.javaResearch?.interviewSummary ?? false,
	};
}

export function mergeProfileConfigs(configs: readonly HarnessProfileConfig[]): HarnessProfileConfig {
	let result: HarnessProfileConfig = {};
	for (const config of configs) {
		result = {
			context: config.context === undefined ? result.context : { ...result.context, ...config.context },
			planning: config.planning === undefined
				? result.planning
				: {
					...result.planning,
					...config.planning,
					javaResearch: {
						...result.planning?.javaResearch,
						...config.planning.javaResearch,
					},
				},
			toolRouting: config.toolRouting === undefined
				? result.toolRouting
				: { ...result.toolRouting, ...config.toolRouting },
			workflow: config.workflow === undefined ? result.workflow : { ...result.workflow, ...config.workflow },
			interaction: config.interaction === undefined
				? result.interaction
				: {
					...result.interaction,
					...config.interaction,
					javaResearch: {
						...result.interaction?.javaResearch,
						...config.interaction.javaResearch,
					},
				},
			memory: config.memory === undefined ? result.memory : { ...result.memory, ...config.memory },
		};
	}
	return result;
}
