// Exercises Phase 2.3.1 treatment records with deterministic fake observations and no model calls.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContextPacket } from "../src/context-packet.ts";
import { MemoryEngine } from "../src/memory-engine.ts";
import { routeMemoryRetrieval } from "../src/retrieval-router.ts";
import {
	applyBenchmarkProfileOnlyL1, PROFILE_ROUTING_ADAPTER, PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH,
	validateProfileRoutingAddendum,
} from "../src/synthetic-user-profile-routing-addendum.ts";
import {
	createSyntheticUserTreatmentRecord,
	type SyntheticUserExperimentGroup,
	type SyntheticUserTreatmentInput,
} from "../src/synthetic-user-experiment-protocol.ts";
import type { BenchmarkToolTelemetry } from "../src/synthetic-user-tool-protocol.ts";

const toolsOff: BenchmarkToolTelemetry = {
	registeredExtensionNames: ["synthetic-user-benchmark-telemetry"],
	registeredToolDefinitions: [],
	registeredToolDefinitionCount: 0,
	modelVisibleToolNames: [],
	modelVisibleToolCount: 0,
	toolExecutionCount: 0,
	structuredToolCallCount: 0,
	invalidStructuredCallCount: 0,
	successfulToolExecutionCount: 0,
};
const l0 = routeMemoryRetrieval("conversation", "解释一个概念。", "persona-1");
const l1 = applyBenchmarkProfileOnlyL1(l0, true);
const gold = { memoryId: "gold-profile-1", content: "解释时先给结论，再逐层展开。" };
const extracted = { memoryId: "extracted-memory-1", content: "回答保持简短并先给结论。" };
const goldSnapshot = {
	id: gold.memoryId, kind: "profile" as const, title: "表达偏好", content: gold.content, version: 1, projectId: "persona-1",
};
const extractedSnapshot = {
	id: extracted.memoryId, kind: "profile" as const, title: "回答偏好", content: extracted.content, version: 2, projectId: "persona-1",
};

function packet(memoryContent?: string) {
	return createContextPacket({
		sessionId: "fake-session",
		phase: "execution",
		profileVersion: "profile-v1",
		memoryIndexVersion: 4,
		blocks: [
			{ kind: "system_policy", content: "固定 Base Prompt。" },
			{ kind: "user_request", content: "说明向量索引的作用。" },
			...(memoryContent === undefined ? [] : [{ kind: "memories" as const, content: memoryContent }]),
		],
	});
}

function treatmentInput(
	group: SyntheticUserExperimentGroup,
	options: Partial<SyntheticUserTreatmentInput> = {},
): SyntheticUserTreatmentInput {
	const injectedMemories = options.injectedMemories ?? [];
	const finalContext = options.finalContext ?? `固定 Base Prompt。\n说明向量索引的作用。${injectedMemories.map(({ content }) => `\n${content}`).join("")}`;
	return {
		group,
		scenarioId: "scenario-fake-1",
		personaId: "persona-1",
		scopeId: "persona-1",
		evaluationId: "evaluation-fake-1",
		taskKind: "conversation",
		request: "说明向量索引的作用。",
		basePromptVersion: "memory-quality-v2.3.2",
		basePromptSha256: "fake-base-prompt-sha256",
		model: {
			provider: "xinqiaoai", model: "qwen4", api: "openai-completions", endpointHost: "xinqiaoai.xyz:15808",
			piRuntimeVersion: "1.6.0", contextWindow: 128000, reasoning: true,
			temperature: "not_configured", seed: "not_configured", maxOutputTokens: "not_configured",
		},
		toolPermissions: toolsOff,
		baselineRoute: l0,
		effectiveRoute: group === "R1" ? l1 : l0,
		routerConfiguration: options.routerConfiguration ?? (group === "R0" || group === "R1" ? {
			version: PROFILE_ROUTING_ADAPTER.version,
			configurationHash: PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH,
		} : null),
		routerObserved: true,
		retrievedMemoryIds: options.retrievedMemoryIds ?? injectedMemories.map(({ id }) => id),
		injectedMemories,
		knownGoldMemories: [gold],
		knownExtractedMemories: [extracted],
		finalContext,
		contextPacket: options.contextPacket ?? packet(injectedMemories.map(({ content }) => content).join("\n")),
		...options,
	};
}

test("M0 declares an empty-memory baseline", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M0"));
	assert.equal(record.memoryCondition, "none");
	assert.equal(record.approvalLabel, "not_applicable");
	assert.deepEqual(record.injectedMemoryIds, []);
});

test("M0 final prompt contains no Gold Memory", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M0"));
	assert.deepEqual(record.promptAudit.goldMemoryIdsVisible, []);
});

test("M0 final prompt contains no predicted memory", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M0"));
	assert.deepEqual(record.promptAudit.extractedMemoryIdsVisible, []);
});

test("M0 rejects an injected target memory", () => {
	assert.throws(() => createSyntheticUserTreatmentRecord(treatmentInput("M0", {
		injectedMemories: [extractedSnapshot],
	})), /synthetic_user_m0_memory_prompt_leak/);
});

test("M0 rejects Gold content in the final prompt", () => {
	assert.throws(() => createSyntheticUserTreatmentRecord(treatmentInput("M0", {
		finalContext: `固定 Base Prompt。${gold.content}`,
	})), /synthetic_user_m0_memory_prompt_leak/);
});

test("M0 rejects extracted memory content in the final prompt", () => {
	assert.throws(() => createSyntheticUserTreatmentRecord(treatmentInput("M0", {
		finalContext: `固定 Base Prompt。${extracted.content}`,
	})), /synthetic_user_m0_memory_prompt_leak/);
});

test("M1 labels automated approval as oracle approval", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M1", {
		injectedMemories: [extractedSnapshot],
	}));
	assert.equal(record.approvalLabel, "oracle_approved");
	assert.notEqual(record.approvalLabel, "user_approved");
});

test("M1 records the extracted memory ID and version", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M1", {
		injectedMemories: [extractedSnapshot],
	}));
	assert.deepEqual(record.injectedMemoryIds, [extracted.memoryId]);
	assert.equal(record.injectedMemories[0]?.version, 2);
});

test("M1 records the injected memory text", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M1", {
		injectedMemories: [extractedSnapshot],
	}));
	assert.equal(record.injectedMemories[0]?.content, extracted.content);
});

test("M1 records pending candidate context separately from user approval", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M1", {
		injectedMemories: [extractedSnapshot],
		supplementalMemoryContext: { source: "capture_pending_candidate", content: "新偏好候选仍待用户审核。" },
	}));
	assert.equal(record.supplementalMemoryContext?.source, "capture_pending_candidate");
	assert.equal(record.supplementalMemoryContext?.content, "新偏好候选仍待用户审核。");
});

test("M2 is labelled as a Gold Memory upper bound", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M2", {
		injectedMemories: [goldSnapshot], finalContext: `固定 Base Prompt。${gold.content}`,
	}));
	assert.equal(record.memoryCondition, "gold_memory_fixture");
	assert.equal(record.approvalLabel, "gold_oracle_upper_bound");
});

test("M2 Gold fixture is recorded as injected content", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M2", {
		injectedMemories: [goldSnapshot], finalContext: `固定 Base Prompt。${gold.content}`,
	}));
	assert.deepEqual(record.injectedMemoryIds, [gold.memoryId]);
	assert.equal(record.promptAudit.goldMemoryIdsVisible[0], gold.memoryId);
});

test("R0 uses the production Router policy", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("R0", {
		injectedMemories: [goldSnapshot], finalContext: "固定 Base Prompt。",
	}));
	assert.equal(record.routerPolicy, "production_router");
	assert.equal(record.effectiveRoute.level, "L0");
});

test("R1 identifies the Benchmark-only Profile L1 adapter", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("R1", {
		injectedMemories: [goldSnapshot], finalContext: `固定 Base Prompt。${gold.content}`,
	}));
	assert.equal(record.routerPolicy, "benchmark_profile_only_l1");
});

test("R1 records an actual L0-to-L1 change", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("R1", {
		injectedMemories: [goldSnapshot], finalContext: `固定 Base Prompt。${gold.content}`,
	}));
	assert.equal(record.baselineRoute.level, "L0");
	assert.equal(record.effectiveRoute.level, "L1");
	assert.equal(record.treatmentChanged, true);
});

test("R0 records no routing treatment change", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("R0"));
	assert.equal(record.treatmentChanged, false);
});

test("R0 L0 refuses Gold Profile injection or prompt leakage", () => {
	assert.throws(() => createSyntheticUserTreatmentRecord(treatmentInput("R0", {
		injectedMemories: [goldSnapshot], finalContext: `固定 Base Prompt。${gold.content}`,
	})), /synthetic_user_r0_gold_profile_prompt_leak/);
});

test("ineligible Profile routing leaves L0 unchanged", () => {
	assert.equal(applyBenchmarkProfileOnlyL1(l0, false), l0);
});

test("already-routed Profile requests keep the production L1 route", () => {
	const productionL1 = routeMemoryRetrieval("conversation", "按我的偏好解释。", "persona-1");
	assert.equal(productionL1.level, "L1");
	assert.equal(applyBenchmarkProfileOnlyL1(productionL1, true), productionL1);
});

test("deep L3 routes are not overwritten by the Profile adapter", () => {
	const deepRoute = routeMemoryRetrieval("conversation", "继续回忆之前的项目。", "persona-1");
	assert.equal(deepRoute.level, "L3");
	assert.equal(applyBenchmarkProfileOnlyL1(deepRoute, true), deepRoute);
});

test("R1 only requests Profile memories", () => {
	assert.equal(l1.memoryKind, "profile");
	assert.equal(l1.scope, "task");
});

test("treatment records preserve tool inventory telemetry", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M0"));
	assert.equal(record.toolPermissions?.modelVisibleToolCount, 0);
	assert.equal(record.toolPermissions?.toolExecutionCount, 0);
});

test("treatment records preserve model and runtime configuration", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M0"));
	assert.equal(record.model.model, "qwen4");
	assert.equal(record.model.api, "openai-completions");
	assert.equal(record.model.piRuntimeVersion, "1.6.0");
	assert.equal(record.model.contextWindow, 128000);
});

test("treatment records preserve context packet, hash, and profile version", () => {
	const contextPacket = packet();
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M0", { contextPacket }));
	assert.equal(record.context.packetId, contextPacket.packetId);
	assert.equal(record.context.contextHash, contextPacket.contextHash);
	assert.equal(record.context.profileVersion, contextPacket.profileVersion);
	assert.equal(record.context.nonMemoryContextHash?.length, 64);
	assert.equal(record.context.memoryContextHash?.length, 64);
	assert.equal(record.context.contextPacketHash?.length, 64);
	assert.equal(record.context.memoryIndexVersion, contextPacket.memoryIndexVersion);
});

test("route treatment records preserve Profile memory IDs", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("R1", {
		injectedMemories: [goldSnapshot], finalContext: `固定 Base Prompt。${gold.content}`,
	}));
	assert.deepEqual(record.profileMemoryIds, [gold.memoryId]);
	assert.deepEqual(record.injectedMemoryIds, [gold.memoryId]);
});

test("treatment records preserve runtime Scope and Retrieved Memory IDs", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("R1", {
		injectedMemories: [goldSnapshot], retrievedMemoryIds: [gold.memoryId],
	}));
	assert.equal(record.protocolVersion, "1.2.0");
	assert.equal(record.scopeId, "persona-1");
	assert.deepEqual(record.retrievedMemoryIds, [gold.memoryId]);
	assert.deepEqual(record.injectedMemoryIds, [gold.memoryId]);
});

test("R0 and R1 treatment records preserve the shared Adapter version and configuration hash", () => {
	for (const group of ["R0", "R1"] as const) {
		const record = createSyntheticUserTreatmentRecord(treatmentInput(group));
		assert.deepEqual(record.routerConfiguration, {
			version: PROFILE_ROUTING_ADAPTER.version,
			configurationHash: PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH,
		});
	}
});

test("paired R0 and R1 records share request and model controls", () => {
	const r0 = createSyntheticUserTreatmentRecord(treatmentInput("R0", {
		injectedMemories: [goldSnapshot], finalContext: "固定 Base Prompt。",
	}));
	const r1 = createSyntheticUserTreatmentRecord(treatmentInput("R1", {
		injectedMemories: [goldSnapshot], finalContext: `固定 Base Prompt。${gold.content}`,
	}));
	assert.equal(r0.requestSha256, r1.requestSha256);
	assert.deepEqual(r0.model, r1.model);
	assert.deepEqual(r0.toolPermissions, r1.toolPermissions);
	assert.equal(r0.basePromptVersion, r1.basePromptVersion);
	assert.equal(r0.contextSchemaVersion, r1.contextSchemaVersion);
});

test("R0 and R1 share base context while recording separate final contexts", () => {
	const r0 = createSyntheticUserTreatmentRecord(treatmentInput("R0", {
		injectedMemories: [goldSnapshot], finalContext: "固定 Base Prompt。", contextPacket: packet(),
	}));
	const r1 = createSyntheticUserTreatmentRecord(treatmentInput("R1", {
		injectedMemories: [goldSnapshot], finalContext: `固定 Base Prompt。${gold.content}`,
		contextPacket: packet(gold.content),
	}));
	assert.equal(r0.context.nonMemoryContextHash, r1.context.nonMemoryContextHash);
	assert.notEqual(r0.context.contextHash, r1.context.contextHash);
});

test("M0 identifies the actual Router observation status", () => {
	const record = createSyntheticUserTreatmentRecord(treatmentInput("M0", { routerObserved: false }));
	assert.equal(record.routerObserved, false);
});

test("fake retrieval selects only the Addendum Gold Profile after the R1 L1 treatment", async () => {
	const source = await readFile(new URL("../benchmarks/synthetic-user/profile-routing-addendum.v1.json", import.meta.url), "utf8");
	const validation = validateProfileRoutingAddendum(JSON.parse(source) as unknown);
	assert.equal(validation.kind, "valid", validation.kind === "invalid" ? validation.issues.join(",") : "");
	if (validation.kind !== "valid") return;
	for (const scenario of validation.addendum.scenarios) {
		const memory = new MemoryEngine(":memory:");
		const profile = scenario.goldProfile;
		const fixture = memory.longTerm.add({
			kind: "profile", projectId: scenario.personaId, taskKind: "conversation", title: "用户表达偏好",
			content: profile.canonicalClaim, source: "合成历史 Profile Fixture", sourceType: "user",
			sourceRef: profile.evidenceRef, sourceQuote: profile.sourceQuote, sourceRevision: null,
		}, 1, "R0/R1 Fake Runtime fixture");
		const baseline = routeMemoryRetrieval("conversation", scenario.task.message, scenario.personaId);
		const treated = applyBenchmarkProfileOnlyL1(baseline, scenario.eligibleForProfileRouting);
		const r0 = memory.longTerm.retrieve("conversation", scenario.personaId, scenario.task.message, {
			memoryScope: baseline.scope, candidateLimit: baseline.candidateLimit,
			mmrLambda: baseline.mmrLambda, ...(baseline.memoryKind === undefined ? {} : { memoryKind: baseline.memoryKind }),
		});
		const r1 = memory.longTerm.retrieve("conversation", scenario.personaId, scenario.task.message, {
			memoryScope: treated.scope, candidateLimit: treated.candidateLimit,
			mmrLambda: treated.mmrLambda, ...(treated.memoryKind === undefined ? {} : { memoryKind: treated.memoryKind }),
		});
		assert.equal(baseline.level, "L0", scenario.scenarioId);
		assert.equal(treated.level, "L1", scenario.scenarioId);
		assert.deepEqual(r0.map(({ entry }) => entry.id), [], scenario.scenarioId);
		assert.deepEqual(r1.map(({ entry }) => entry.id), [fixture.id], scenario.scenarioId);
		memory.close();
	}
});
