// Defines auditable treatment conditions for Synthetic User Benchmark runs.

import { createHash } from "node:crypto";
import type { ContextPacketMetadata } from "./context-packet.ts";
import type { MemoryKind } from "./long-term-memory.ts";
import type { RetrievalRoute } from "./retrieval-router.ts";
import type { BenchmarkToolTelemetry } from "./synthetic-user-tool-protocol.ts";

export type SyntheticUserExperimentGroup = "M0" | "M1" | "M2" | "R0" | "R1";

export type SyntheticUserRouterConfiguration = {
	version: string;
	configurationHash: string;
};

export const SYNTHETIC_USER_EXPERIMENT_GROUPS = [
	{ group: "M0", experiment: "memory_quality", memoryCondition: "none", approvalLabel: "not_applicable", routerPolicy: "production_router" },
	{ group: "M1", experiment: "memory_quality", memoryCondition: "extracted_memory", approvalLabel: "oracle_approved", routerPolicy: "production_router" },
	{ group: "M2", experiment: "memory_quality", memoryCondition: "gold_memory_fixture", approvalLabel: "gold_oracle_upper_bound", routerPolicy: "production_router" },
	{ group: "R0", experiment: "profile_routing", memoryCondition: "gold_profile_fixture", approvalLabel: "gold_oracle_upper_bound", routerPolicy: "production_router" },
	{ group: "R1", experiment: "profile_routing", memoryCondition: "gold_profile_fixture", approvalLabel: "gold_oracle_upper_bound", routerPolicy: "benchmark_profile_only_l1" },
] as const;

export type TreatmentMemorySnapshot = {
	id: string;
	sourceMemoryId?: string;
	kind: MemoryKind;
	title: string;
	content: string;
	version: number;
	projectId: string | null;
};

export type SyntheticUserTreatmentRecord = {
	protocolVersion: "1.1.0";
	experiment: "memory_quality" | "profile_routing";
	group: SyntheticUserExperimentGroup;
	scenarioId: string;
	personaId: string;
	scopeId: string | null;
	evaluationId: string;
	requestSha256: string;
	basePromptVersion: string;
	contextSchemaVersion: "context-packet-v1";
	model: {
		provider: string;
		model: string;
		api: string;
		endpointHost: string;
		piRuntimeVersion: string;
		contextWindow: number;
		reasoning: boolean;
		temperature: string;
		seed: string;
		maxOutputTokens: string;
	};
	toolPermissions: BenchmarkToolTelemetry | null;
	memoryCondition: "none" | "extracted_memory" | "gold_memory_fixture" | "gold_profile_fixture";
	approvalLabel: "not_applicable" | "oracle_approved" | "gold_oracle_upper_bound";
	routerPolicy: "production_router" | "benchmark_profile_only_l1";
	routerConfiguration: SyntheticUserRouterConfiguration | null;
	baselineRoute: RetrievalRoute;
	effectiveRoute: RetrievalRoute;
	routerObserved: boolean;
	treatmentChanged: boolean;
	retrievedMemoryIds: readonly string[];
	injectedMemoryIds: readonly string[];
	profileMemoryIds: readonly string[];
	injectedMemories: readonly TreatmentMemorySnapshot[];
	supplementalMemoryContext?: {
		source: "capture_pending_candidate" | "gold_transition_fixture";
		content: string;
	};
	promptAudit: {
		goldMemoryIdsVisible: readonly string[];
		extractedMemoryIdsVisible: readonly string[];
	};
	context: {
		packetId?: string;
		contextHash?: string;
		nonMemoryContextHash?: string;
		profileVersion?: string;
	};
};

export type SyntheticUserTreatmentInput = {
	group: SyntheticUserExperimentGroup;
	scenarioId: string;
	personaId: string;
	scopeId: string | null;
	evaluationId: string;
	request: string;
	basePromptVersion: string;
	model: SyntheticUserTreatmentRecord["model"];
	toolPermissions: BenchmarkToolTelemetry | null;
	routerConfiguration: SyntheticUserRouterConfiguration | null;
	baselineRoute: RetrievalRoute;
	effectiveRoute: RetrievalRoute;
	routerObserved: boolean;
	retrievedMemoryIds: readonly string[];
	injectedMemories: readonly TreatmentMemorySnapshot[];
	supplementalMemoryContext?: SyntheticUserTreatmentRecord["supplementalMemoryContext"];
	knownGoldMemories: readonly { memoryId: string; content: string }[];
	knownExtractedMemories: readonly { memoryId: string; content: string }[];
	finalContext: string;
	contextPacket?: ContextPacketMetadata;
};

/** Builds the immutable audit record for one M0/M1/M2 or R0/R1 execution. */
export function createSyntheticUserTreatmentRecord(input: SyntheticUserTreatmentInput): SyntheticUserTreatmentRecord {
	const experiment = input.group === "R0" || input.group === "R1" ? "profile_routing" : "memory_quality";
	const memoryCondition = memoryConditionFor(input.group);
	const approvalLabel = approvalLabelFor(input.group);
	const goldMemoryIdsVisible = visibleMemoryIds(input.finalContext, input.knownGoldMemories);
	const extractedMemoryIdsVisible = visibleMemoryIds(input.finalContext, input.knownExtractedMemories);
	if (input.group === "M0" && (input.injectedMemories.length > 0 || goldMemoryIdsVisible.length > 0 || extractedMemoryIdsVisible.length > 0)) {
		throw new Error("synthetic_user_m0_memory_prompt_leak");
	}
	const goldMemoryIdSet = new Set(input.knownGoldMemories.map(({ memoryId }) => memoryId));
	const injectedGoldIds = input.injectedMemories.flatMap(({ sourceMemoryId }) =>
		sourceMemoryId !== undefined && goldMemoryIdSet.has(sourceMemoryId) ? [sourceMemoryId] : [],
	);
	if (input.group === "R0" && input.baselineRoute.level === "L0" &&
		(goldMemoryIdsVisible.length > 0 || injectedGoldIds.length > 0)) {
		throw new Error("synthetic_user_r0_gold_profile_prompt_leak");
	}
	const injectedMemoryIds = input.injectedMemories.map(({ id }) => id);
	return {
		protocolVersion: "1.1.0",
		experiment,
		group: input.group,
		scenarioId: input.scenarioId,
		personaId: input.personaId,
		scopeId: input.scopeId,
		evaluationId: input.evaluationId,
		requestSha256: createHash("sha256").update(input.request, "utf8").digest("hex"),
		basePromptVersion: input.basePromptVersion,
		contextSchemaVersion: "context-packet-v1",
		model: input.model,
		toolPermissions: input.toolPermissions,
		memoryCondition,
		approvalLabel,
		routerPolicy: input.group === "R1" ? "benchmark_profile_only_l1" : "production_router",
		routerConfiguration: input.routerConfiguration,
		baselineRoute: input.baselineRoute,
		effectiveRoute: input.effectiveRoute,
		routerObserved: input.routerObserved,
		treatmentChanged: input.baselineRoute.level !== input.effectiveRoute.level,
		retrievedMemoryIds: input.retrievedMemoryIds,
		injectedMemoryIds,
		profileMemoryIds: input.injectedMemories.filter(({ kind }) => kind === "profile").map(({ id }) => id),
		injectedMemories: input.injectedMemories,
		...(input.supplementalMemoryContext === undefined ? {} : { supplementalMemoryContext: input.supplementalMemoryContext }),
		promptAudit: { goldMemoryIdsVisible, extractedMemoryIdsVisible },
		context: input.contextPacket === undefined ? {} : {
			packetId: input.contextPacket.packetId,
			contextHash: input.contextPacket.contextHash,
			nonMemoryContextHash: nonMemoryContextHash(input.contextPacket),
			...(input.contextPacket.profileVersion === undefined ? {} : { profileVersion: input.contextPacket.profileVersion }),
		},
	};
}

function memoryConditionFor(group: SyntheticUserExperimentGroup): SyntheticUserTreatmentRecord["memoryCondition"] {
	switch (group) {
		case "M0": return "none";
		case "M1": return "extracted_memory";
		case "M2": return "gold_memory_fixture";
		case "R0":
		case "R1": return "gold_profile_fixture";
	}
}

function approvalLabelFor(group: SyntheticUserExperimentGroup): SyntheticUserTreatmentRecord["approvalLabel"] {
	switch (group) {
		case "M0": return "not_applicable";
		case "M1": return "oracle_approved";
		case "M2":
		case "R0":
		case "R1": return "gold_oracle_upper_bound";
	}
}

function visibleMemoryIds(
	context: string,
	memories: readonly { memoryId: string; content: string }[],
): string[] {
	return memories.filter(({ content }) => context.includes(content)).map(({ memoryId }) => memoryId);
}

function nonMemoryContextHash(packet: ContextPacketMetadata): string {
	const hash = createHash("sha256");
	hash.update(`${packet.phase}\0${packet.profileVersion ?? ""}\0${packet.memoryIndexVersion ?? ""}\0`);
	for (const block of packet.blocks) {
		if (block.kind === "memories") continue;
		hash.update(`${block.kind}\0${block.contentHash}\0${block.sourceRef ?? ""}\0${block.sourceVersion ?? ""}\0`);
	}
	return hash.digest("hex");
}
