// Defines auditable treatment conditions and context fingerprints for Synthetic User Benchmark runs.

import { createHash, type Hash } from "node:crypto";
import type { ContextBlock, ContextBlockMetadata, ContextPacket } from "./context-packet.ts";
import type { TaskKind } from "./context-engine.ts";
import type { MemoryKind } from "./long-term-memory.ts";
import type { RetrievalRoute } from "./retrieval-router.ts";
import type { BenchmarkToolTelemetry } from "./synthetic-user-tool-protocol.ts";

export type SyntheticUserExperimentGroup = "M0" | "M1" | "M2" | "R0" | "R1";

export type TreatmentMemorySnapshot = {
	id: string;
	sourceMemoryId?: string;
	kind: MemoryKind;
	title: string;
	content: string;
	version: number;
	projectId: string | null;
};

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

export type ContextPacketHashes = {
	basePromptHash: string;
	nonMemoryContextHash: string;
	memoryContextHash: string;
	contextPacketHash: string;
};

export type SyntheticUserContextPacketSnapshot = {
	schemaVersion: "context-packet-v1";
	taskKind: TaskKind;
	scopeId: string | null;
	requestSha256: string;
	basePromptVersion: string;
	basePromptSha256: string;
	hashes: ContextPacketHashes;
	packet: ContextPacket;
	memorySnapshots: readonly Omit<TreatmentMemorySnapshot, "content">[];
};

export type SyntheticUserTreatmentRecord = {
	protocolVersion: "1.2.0";
	experiment: "memory_quality" | "profile_routing";
	group: SyntheticUserExperimentGroup;
	scenarioId: string;
	personaId: string;
	scopeId: string | null;
	evaluationId: string;
	taskKind: TaskKind;
	requestSha256: string;
	basePromptVersion: string;
	basePromptSha256: string;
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
		memoryIndexVersion?: number;
		nonMemoryContextHash?: string;
		memoryContextHash?: string;
		contextPacketHash?: string;
		profileVersion?: string;
	};
};

export type SyntheticUserTreatmentInput = {
	group: SyntheticUserExperimentGroup;
	scenarioId: string;
	personaId: string;
	scopeId: string | null;
	evaluationId: string;
	taskKind: TaskKind;
	request: string;
	basePromptVersion: string;
	basePromptSha256: string;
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
	contextPacket?: ContextPacket;
};

/** Hashes the context the model can see while keeping memory changes separate from other inputs. */
export function hashSyntheticUserContextPacket(input: {
	packet: ContextPacket;
	taskKind: TaskKind;
	scopeId: string | null;
	request: string;
	basePromptVersion: string;
	basePromptSha256: string;
	injectedMemories: readonly TreatmentMemorySnapshot[];
}): ContextPacketHashes {
	return {
		basePromptHash: input.basePromptSha256,
		nonMemoryContextHash: hashNonMemoryContext(input),
		memoryContextHash: hashMemoryContext(input.packet, visibleMemorySnapshots(input.packet, input.injectedMemories)),
		contextPacketHash: hashFullContextPacket(input.packet),
	};
}

/** Captures the full post-policy Context Packet and its memory provenance for a benchmark result. */
export function createSyntheticUserContextPacketSnapshot(input: {
	packet: ContextPacket;
	taskKind: TaskKind;
	scopeId: string | null;
	request: string;
	basePromptVersion: string;
	basePromptSha256: string;
	injectedMemories: readonly TreatmentMemorySnapshot[];
}): SyntheticUserContextPacketSnapshot {
	return {
		schemaVersion: "context-packet-v1",
		taskKind: input.taskKind,
		scopeId: input.scopeId,
		requestSha256: sha256(input.request),
		basePromptVersion: input.basePromptVersion,
		basePromptSha256: input.basePromptSha256,
		hashes: hashSyntheticUserContextPacket(input),
		packet: input.packet,
		memorySnapshots: visibleMemorySnapshots(input.packet, input.injectedMemories).map(({ content: _content, ...memory }) => memory),
	};
}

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
	const context: SyntheticUserTreatmentRecord["context"] = input.contextPacket === undefined ? {} : {
		packetId: input.contextPacket.packetId,
		contextHash: input.contextPacket.contextHash,
		...(input.contextPacket.memoryIndexVersion === undefined ? {} : { memoryIndexVersion: input.contextPacket.memoryIndexVersion }),
		...hashSyntheticUserContextPacket({
			packet: input.contextPacket,
			taskKind: input.taskKind,
			scopeId: input.scopeId,
			request: input.request,
			basePromptVersion: input.basePromptVersion,
			basePromptSha256: input.basePromptSha256,
			injectedMemories: input.injectedMemories,
		}),
		...(input.contextPacket.profileVersion === undefined ? {} : { profileVersion: input.contextPacket.profileVersion }),
	};
	return {
		protocolVersion: "1.2.0",
		experiment,
		group: input.group,
		scenarioId: input.scenarioId,
		personaId: input.personaId,
		scopeId: input.scopeId,
		evaluationId: input.evaluationId,
		taskKind: input.taskKind,
		requestSha256: sha256(input.request),
		basePromptVersion: input.basePromptVersion,
		basePromptSha256: input.basePromptSha256,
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
		context,
	};
}

function hashNonMemoryContext(input: Parameters<typeof hashSyntheticUserContextPacket>[0]): string {
	const hash = createHash("sha256");
	addField(hash, "algorithm", "non-memory-context-v1");
	addField(hash, "taskKind", input.taskKind);
	addNullableField(hash, "scopeId", input.scopeId);
	addField(hash, "requestSha256", sha256(input.request));
	addField(hash, "basePromptVersion", input.basePromptVersion);
	addField(hash, "basePromptSha256", input.basePromptSha256);
	addField(hash, "phase", input.packet.phase);
	addOptionalField(hash, "profileVersion", input.packet.profileVersion);
	addOptionalField(hash, "workspaceRevision", input.packet.workspaceRevision);
	addOptionalField(hash, "taskRevision", input.packet.taskRevision);
	addOptionalField(hash, "model", input.packet.model);
	addBudgetPolicy(hash, input.packet);
	const blocks = input.packet.blocks.filter(({ kind }) => kind !== "memories" && kind !== "skills");
	addField(hash, "nonMemoryBlockCount", String(blocks.length));
	for (const [index, block] of blocks.entries()) addContextBlock(hash, block, index);
	return hash.digest("hex");
}

function hashMemoryContext(packet: ContextPacket, memories: readonly TreatmentMemorySnapshot[]): string {
	const hash = createHash("sha256");
	addField(hash, "algorithm", "memory-context-v1");
	const blocks = packet.blocks.filter(({ kind }) => kind === "memories" || kind === "skills");
	addField(hash, "memoryBlockCount", String(blocks.length));
	for (const [index, block] of blocks.entries()) addContextBlock(hash, block, index);
	addField(hash, "visibleMemoryCount", String(memories.length));
	for (const [index, memory] of memories.entries()) {
		addField(hash, `memory.${index}.id`, memory.id);
		addOptionalField(hash, `memory.${index}.sourceMemoryId`, memory.sourceMemoryId);
		addField(hash, `memory.${index}.kind`, memory.kind);
		addField(hash, `memory.${index}.title`, memory.title);
		addField(hash, `memory.${index}.version`, String(memory.version));
		addNullableField(hash, `memory.${index}.projectId`, memory.projectId);
	}
	return hash.digest("hex");
}

function hashFullContextPacket(packet: ContextPacket): string {
	const hash = createHash("sha256");
	addField(hash, "algorithm", "context-packet-v1");
	addField(hash, "packetId", packet.packetId);
	addOptionalField(hash, "parentPacketId", packet.parentPacketId);
	addOptionalField(hash, "runId", packet.runId);
	addField(hash, "sessionId", packet.sessionId);
	addField(hash, "phase", packet.phase);
	addOptionalField(hash, "profileVersion", packet.profileVersion);
	addOptionalField(hash, "memoryIndexVersion", packet.memoryIndexVersion);
	addOptionalField(hash, "workspaceRevision", packet.workspaceRevision);
	addOptionalField(hash, "taskRevision", packet.taskRevision);
	addOptionalField(hash, "model", packet.model);
	addField(hash, "contextHash", packet.contextHash);
	addField(hash, "totalTokenEstimate", String(packet.totalTokenEstimate));
	addField(hash, "blockCount", String(packet.blocks.length));
	for (const [index, block] of packet.blocks.entries()) {
		addField(hash, `block.${index}.blockId`, block.blockId);
		addContextBlock(hash, block, index);
	}
	addBudgetReport(hash, packet);
	addCompressionReport(hash, packet);
	return hash.digest("hex");
}

function addBudgetPolicy(hash: Hash, packet: ContextPacket): void {
	const budget = packet.budget;
	addField(hash, "budgetPolicyPresent", budget === undefined ? "0" : "1");
	if (budget === undefined) return;
	addField(hash, "budget.maxInputTokens", String(budget.maxInputTokens));
	addField(hash, "budget.maxOutputTokens", String(budget.maxOutputTokens));
	addField(hash, "budget.safetyMarginTokens", String(budget.safetyMarginTokens));
	addField(hash, "budget.availableTokens", String(budget.availableTokens));
}

function addBudgetReport(hash: Hash, packet: ContextPacket): void {
	const budget = packet.budget;
	addField(hash, "budgetReportPresent", budget === undefined ? "0" : "1");
	if (budget === undefined) return;
	addField(hash, "budget.usedTokens", String(budget.usedTokens));
	addField(hash, "budget.overBudget", budget.overBudget ? "1" : "0");
	addField(hash, "budget.omittedCount", String(budget.omittedBlocks.length));
	for (const [index, block] of budget.omittedBlocks.entries()) {
		addBlockMetadata(hash, block, `omitted.${index}`);
	}
}

function addCompressionReport(hash: Hash, packet: ContextPacket): void {
	const compression = packet.compression;
	addField(hash, "compressionPresent", compression === undefined ? "0" : "1");
	if (compression === undefined) return;
	addField(hash, "compression.level", compression.level);
	addField(hash, "compression.cacheHits", String(compression.cacheHits));
	addField(hash, "compression.cacheMisses", String(compression.cacheMisses));
	addField(hash, "compression.availableTokens", String(compression.availableTokens));
	addField(hash, "compression.usageRatio", String(compression.usageRatio));
	addField(hash, "compression.inputTokens", String(compression.inputTokens));
	addField(hash, "compression.outputTokens", String(compression.outputTokens));
	addField(hash, "compression.removedCount", String(compression.removedBlocks.length));
	for (const [index, block] of compression.removedBlocks.entries()) {
		addBlockMetadata(hash, block, `compression.removed.${index}`);
	}
	addField(hash, "compression.changedCount", String(compression.changedBlocks.length));
	for (const [index, block] of compression.changedBlocks.entries()) {
		addField(hash, `compression.changed.${index}.blockId`, block.blockId);
		addField(hash, `compression.changed.${index}.originalHash`, block.originalHash);
		addField(hash, `compression.changed.${index}.compressedHash`, block.compressedHash);
		addField(hash, `compression.changed.${index}.removedLines`, String(block.removedLines));
	}
}

function addContextBlock(hash: Hash, block: ContextBlock, index: number): void {
	addField(hash, `block.${index}.stableId`, `${block.kind}:${index}`);
	addBlockMetadata(hash, block, `block.${index}`);
	addField(hash, `block.${index}.content`, block.content);
}

function addBlockMetadata(hash: Hash, block: ContextBlockMetadata, prefix: string): void {
	addField(hash, `${prefix}.kind`, block.kind);
	addOptionalField(hash, `${prefix}.format`, block.format);
	addOptionalField(hash, `${prefix}.sourceRef`, block.sourceRef);
	addOptionalField(hash, `${prefix}.sourceVersion`, block.sourceVersion);
	addField(hash, `${prefix}.priority`, String(block.priority));
	addField(hash, `${prefix}.required`, block.required ? "1" : "0");
	addField(hash, `${prefix}.placement`, block.placement);
	addField(hash, `${prefix}.tokenEstimate`, String(block.tokenEstimate));
	addField(hash, `${prefix}.contentHash`, block.contentHash);
}

function visibleMemorySnapshots(
	packet: ContextPacket,
	memories: readonly TreatmentMemorySnapshot[],
): TreatmentMemorySnapshot[] {
	const visibleIds = new Set(packet.blocks
		.filter(({ kind }) => kind === "memories" || kind === "skills")
		.flatMap(({ sourceRef }) => sourceRef?.split(",") ?? []));
	return memories.filter(({ id }) => visibleIds.has(id));
}

function addField(hash: Hash, label: string, value: string): void {
	addString(hash, label);
	addString(hash, value);
}

function addOptionalField(hash: Hash, label: string, value: string | number | undefined): void {
	addField(hash, `${label}.present`, value === undefined ? "0" : "1");
	if (value !== undefined) addField(hash, label, String(value));
}

function addNullableField(hash: Hash, label: string, value: string | null): void {
	addField(hash, `${label}.present`, value === null ? "0" : "1");
	if (value !== null) addField(hash, label, value);
}

function addString(hash: Hash, value: string): void {
	hash.update(`${value.length}:${value}`);
}

function sha256(value: string): string {
	return createHash("sha256").update(value, "utf8").digest("hex");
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
