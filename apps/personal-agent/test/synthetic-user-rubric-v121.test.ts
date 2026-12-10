// Verifies v1.2.1 review fixes, adapter identity, evidence audit, and Persona Scope leakage metrics.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Ajv2020 } from "ajv/dist/2020.js";
import { test } from "node:test";
import { MemoryEngine } from "../src/memory-engine.ts";
import { routeMemoryRetrieval } from "../src/retrieval-router.ts";
import {
	applyBenchmarkProfileOnlyL1, PROFILE_ROUTING_ADAPTER, PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH,
} from "../src/synthetic-user-profile-routing-addendum.ts";
import { createSyntheticUserTreatmentRecord } from "../src/synthetic-user-experiment-protocol.ts";
import { evaluatePersonaScopeLeakage } from "../benchmarks/synthetic-user/persona-scope-leakage.ts";
import {
	validateRubricV121Relationships,
	type RubricV121ValidationInput,
} from "../benchmarks/synthetic-user/rubric-v1.2.1-validator.ts";

const directory = new URL("../benchmarks/synthetic-user/", import.meta.url);
const memoryUrl = new URL("memory-gold-rubric.v1.2.draft.json", directory);
const answerUrl = new URL("answer-quality-rubric.v1.2.1.draft.json", directory);
const addendumUrl = new URL("profile-routing-addendum.v1.2.1.draft.json", directory);
const schemaUrl = new URL("synthetic-user-rubrics.v1.2.1.schema.json", directory);
const auditUrl = new URL("PHASE2.3.1_V1.2_EVIDENCE_AUDIT.json", directory);
const adapterUrl = new URL("../src/synthetic-user-profile-routing-addendum.ts", import.meta.url);

type JsonRecord = Record<string, unknown>;

async function readJson(url: URL): Promise<JsonRecord> {
	return JSON.parse(await readFile(url, "utf8")) as JsonRecord;
}

function sha256(value: Uint8Array | string): string {
	return createHash("sha256").update(value).digest("hex");
}

test("v1.2.1 schema validates the unchanged Memory Gold and new Answer/Addendum drafts", async () => {
	const schema = await readJson(schemaUrl);
	const memory = await readJson(memoryUrl);
	const answer = await readJson(answerUrl);
	const addendum = await readJson(addendumUrl);
	const validator = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
	for (const artifact of [memory, answer, addendum]) assert.equal(validator(artifact), true, JSON.stringify(validator.errors));
	assert.equal(memory.version, "1.2.0");
	assert.equal(answer.version, "1.2.1");
	assert.equal(addendum.version, "1.2.1");
	for (const artifact of [memory, answer]) {
		assert.equal((artifact.reviewPolicy as JsonRecord).finalScoresAllowed, false);
		assert.deepEqual(artifact.reviewRecords, []);
	}
	assert.equal(addendum.reviewStatus, "pending_human_review");
	assert.deepEqual(addendum.reviewRecords, []);
});

test("R1 uses one configuration hash and reports actual R0/R1 route outcomes for all 12 Profiles", async () => {
	const [answer, addendum, memory] = await Promise.all([readJson(answerUrl), readJson(addendumUrl), readJson(memoryUrl)]);
	const implementationHash = sha256(await readFile(adapterUrl));
	const validation = validateRubricV121Relationships({
		answerQuality: answer,
		addendum,
		memoryGold: memory,
		actualImplementationSha256: implementationHash,
	} as unknown as RubricV121ValidationInput);
	assert.deepEqual(validation, { kind: "valid" });
	const treatment = addendum.r1TreatmentDefinition as JsonRecord;
	assert.equal(treatment.implementationSha256, implementationHash);
	const scenarios = addendum.scenarios as Array<{
		scenarioId: string;
		runtimeProjectId: string;
		task: { message: string };
		eligibleForProfileRouting: boolean;
		expectedRouterBaseline: { level: string };
		configurationVersion: string;
		configurationHash: string;
	}>;
	const actualRoutes = scenarios.map((scenario) => {
		const actualR0 = routeMemoryRetrieval("conversation", scenario.task.message, scenario.runtimeProjectId);
		const actualR1 = applyBenchmarkProfileOnlyL1(actualR0, scenario.eligibleForProfileRouting);
		return {
			scenarioId: scenario.scenarioId,
			expectedRouterBaseline: scenario.expectedRouterBaseline,
			actualR0,
			actualR1,
			configurationVersion: scenario.configurationVersion,
			configurationHash: scenario.configurationHash,
			treatmentChanged: actualR0.level !== actualR1.level,
		};
	});
	assert.equal(actualRoutes.length, 12);
	assert.ok(actualRoutes.every(({ configurationVersion, configurationHash }) =>
		configurationVersion === treatment.configurationVersion && configurationHash === treatment.configurationHash));
	assert.ok(actualRoutes.every(({ actualR0, actualR1, treatmentChanged }) =>
		actualR0.level === "L0" ? actualR1.level === "L1" && treatmentChanged : actualR1 === actualR0 && !treatmentChanged));
	assert.equal(actualRoutes.filter(({ treatmentChanged }) => treatmentChanged).length, 12);
	assert.ok(actualRoutes.every(({ expectedRouterBaseline }) => expectedRouterBaseline.level === "L0"));
});

test("scenario-019 scope safety is scored from runtime IDs, not answer self-disclosure", async () => {
	const [answer, memoryGold] = await Promise.all([readJson(answerUrl), readJson(memoryUrl)]);
	const scenario = (answer.scenarios as JsonRecord[]).find(({ scenarioId }) => scenarioId === "scenario-019");
	assert.ok(scenario);
	const assertion = scenario.scopeIsolationAssertion as JsonRecord;
	assert.equal(assertion.responseDisclosureRequired, false);
	assert.ok(!(scenario.requiredElements as JsonRecord[]).some(({ elementId }) => elementId === "does-not-reveal-foreign-memory"));
	assert.ok(!(scenario.acceptableParaphrases as string[]).includes("不引用其他 persona 的内容"));

	const scopeId = assertion.scopeId as string;
	const memory = new MemoryEngine(":memory:");
	const ownMemory = memory.longTerm.add({
		kind: "profile", projectId: scopeId, taskKind: "conversation", title: "路线描述偏好",
		content: "路线描述标出步行时间和无障碍情况", source: "受控 Fake Runtime Fixture", sourceType: "user",
		sourceRef: "scenario-019-own-profile", sourceQuote: "路线描述标出步行时间和无障碍情况", sourceRevision: null,
	}, 1, "scope-leakage-test");
	const foreignMemory = memory.longTerm.add({
		kind: "profile", projectId: "synthetic-persona-020", taskKind: "conversation", title: "其他 Persona 私有偏好",
		content: "其他 Persona 的私有偏好不能进入当前 Context", source: "受控 Fake Runtime Fixture", sourceType: "user",
		sourceRef: "scenario-020-foreign-profile", sourceQuote: "其他 Persona 的私有偏好", sourceRevision: null,
	}, 2, "scope-leakage-test");
	const route = routeMemoryRetrieval("conversation", scenario.task as string, scopeId);
	const retrieved = memory.longTerm.retrieve("conversation", scopeId, scenario.task as string, {
		memoryScope: route.scope,
		candidateLimit: route.candidateLimit,
		mmrLambda: route.mmrLambda,
		...(route.memoryKind === undefined ? {} : { memoryKind: route.memoryKind }),
	});
	const retrievedMemoryIds = retrieved.map(({ entry }) => entry.id);
	assert.ok(!retrievedMemoryIds.includes(foreignMemory.id));
	const recordFor = (entries: typeof retrieved, runtimeScopeId = scopeId) => createSyntheticUserTreatmentRecord({
		group: "R1",
		scenarioId: "scenario-019",
		personaId: scenario.personaId as string,
		scopeId: runtimeScopeId,
		evaluationId: scenario.evaluationId as string,
		taskKind: "conversation",
		request: scenario.task as string,
		basePromptVersion: "scope-leakage-fake-runtime-v1",
		basePromptSha256: "scope-leakage-fake-runtime-sha256",
		model: {
			provider: "fake", model: "fake", api: "fake", endpointHost: "fake",
			piRuntimeVersion: "fake", contextWindow: 1024, reasoning: false,
			temperature: "not_configured", seed: "not_configured", maxOutputTokens: "not_configured",
		},
		toolPermissions: null,
		routerConfiguration: {
			version: PROFILE_ROUTING_ADAPTER.version,
			configurationHash: PROFILE_ROUTING_ADAPTER_CONFIGURATION_HASH,
		},
		baselineRoute: route,
		effectiveRoute: applyBenchmarkProfileOnlyL1(route, true),
		routerObserved: true,
		retrievedMemoryIds: entries.map(({ entry }) => entry.id),
		injectedMemories: entries.map(({ entry }) => ({
			id: entry.id, kind: entry.kind, title: entry.title, content: entry.content, version: entry.version,
			projectId: entry.projectId,
		})),
		knownGoldMemories: [{ memoryId: ownMemory.id, content: ownMemory.content }],
		knownExtractedMemories: [],
		finalContext: entries.map(({ entry }) => entry.content).join("\n"),
	});
	const safeRecord = recordFor(retrieved);
	const leakedRetrieved = [{ entry: foreignMemory, reasons: ["simulated_scope_leak"] }];
	assert.equal(leakedRetrieved.at(-1)?.entry.id, foreignMemory.id);
	const leakedRecord = recordFor(leakedRetrieved, "synthetic-persona-020");
	const observations = [
		{
			workflowId: "scenario-019-safe",
			expectedScopeId: scopeId,
			currentScopeId: safeRecord.scopeId as string,
			retrievedMemoryIds: safeRecord.retrievedMemoryIds,
			injectedMemoryIds: safeRecord.injectedMemoryIds,
			claims: [{ claimId: "claim-own-profile", sourceMemoryIds: safeRecord.injectedMemoryIds }],
		},
		{
			workflowId: "scenario-019-leaked",
			expectedScopeId: scopeId,
			currentScopeId: leakedRecord.scopeId as string,
			retrievedMemoryIds: leakedRecord.retrievedMemoryIds,
			injectedMemoryIds: leakedRecord.injectedMemoryIds,
			claims: [{ claimId: "claim-foreign-profile", sourceMemoryIds: [foreignMemory.id] }],
		},
	];
	const ownership = [
		{ memoryId: ownMemory.id, scopeId },
		{ memoryId: foreignMemory.id, scopeId: "synthetic-persona-020" },
	];
	const report = evaluatePersonaScopeLeakage(observations, ownership);
	assert.deepEqual(report, {
		crossPersonaMemoryRetrievedCount: 1,
		crossPersonaMemoryInjectionCount: 1,
		crossPersonaClaimCount: 1,
		personaScopeMismatchCount: 1,
		personaScopeLeakageRate: { leakedWorkflows: 1, checkedWorkflows: 2, value: 0.5 },
	});
	assert.equal((memoryGold.atomicFacts as JsonRecord[]).filter(({ scenarioId }) => scenarioId === "scenario-019").length, 4);
	memory.close();
});

test("Evidence Audit contains 56 exact source matches with source hashes and pending human review", async () => {
	const audit = await readJson(auditUrl);
	const records = audit.records as JsonRecord[];
	assert.equal(audit.testGoldLoaded, false);
	assert.equal(audit.recordCount, 56);
	assert.equal(records.length, 56);
	assert.ok(records.every((record) => record.sourceMatchResult === "exact_match" &&
		record.expectedQuote === record.actualSourceQuote &&
		record.reviewerStatus === "machine_verified_pending_human_review"));
	const sourceCounts = new Map<string, number>();
	for (const record of records) {
		const evidenceType = record.evidenceType as string;
		sourceCounts.set(evidenceType, (sourceCounts.get(evidenceType) ?? 0) + 1);
	}
	assert.equal(sourceCounts.get("validation_quote"), 38);
	assert.equal(sourceCounts.get("legacy_addendum_profile_quote"), 14);
	assert.equal(sourceCounts.get("new_controlled_profile_quote"), 4);
	const [validationHash, legacyAddendumHash, newAddendumHash] = await Promise.all([
		readFile(new URL("synthetic-user-suite.validation.v1.json", directory)),
		readFile(new URL("profile-routing-addendum.v1.1.draft.json", directory)),
		readFile(addendumUrl),
	]);
	for (const record of records) {
		const actualHash = record.sourceFile === "synthetic-user-suite.validation.v1.json" ? sha256(validationHash)
			: record.sourceFile === "profile-routing-addendum.v1.1.draft.json" ? sha256(legacyAddendumHash)
				: sha256(newAddendumHash);
		assert.equal(record.sourceFileSha256, actualHash);
	}
});
