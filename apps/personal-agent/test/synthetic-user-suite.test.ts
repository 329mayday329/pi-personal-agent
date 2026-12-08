import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BENCHMARK_SPLITS, PERSONA_ARCHETYPES, SCENARIO_TYPES, validateSyntheticUserSuite } from "../src/synthetic-user-benchmark-config.ts";
import { loadSyntheticUserSuite } from "../src/synthetic-user-suite-loader.ts";

type JsonObject = Record<string, unknown>;
type JsonSuite = JsonObject & { personas: JsonObject[]; scenarios: JsonObject[] };

const suitePath = fileURLToPath(new URL("../benchmarks/synthetic-user/synthetic-user-suite.v1.json", import.meta.url));
const schemaPath = new URL("../benchmarks/synthetic-user/synthetic-user-suite.v1.schema.json", import.meta.url);

async function suiteFixture(): Promise<JsonSuite> {
	return JSON.parse(await readFile(suitePath, "utf8")) as JsonSuite;
}

function scenarioByType(suite: JsonSuite, type: string): JsonObject {
	const scenario = suite.scenarios.find((entry) => entry.scenarioType === type);
	assert.ok(scenario);
	return scenario;
}

function memoryAt(scenario: JsonObject, index = 0): JsonObject {
	const memories = scenario.goldMemories as JsonObject[];
	const memory = memories[index];
	assert.ok(memory);
	return memory;
}

function evaluationAt(scenario: JsonObject, index = 0): JsonObject {
	const evaluations = scenario.evaluationTasks as JsonObject[];
	const evaluation = evaluations[index];
	assert.ok(evaluation);
	return evaluation;
}

function assertIssue(value: unknown, issue: string): void {
	const result = validateSyntheticUserSuite(value);
	assert.equal(result.kind, "invalid");
	if (result.kind === "invalid") assert.ok(result.issues.some((entry) => entry.includes(issue)), result.issues.join(", "));
}

test("synthetic-user suite meets v1 distributions, evidence, safety, and isolation requirements", async () => {
	const result = validateSyntheticUserSuite(await suiteFixture());
	assert.equal(result.kind, "valid", result.kind === "invalid" ? result.issues.join(", ") : "");
	if (result.kind !== "valid") return;
	assert.equal(result.counts.personaCount, 50);
	assert.equal(result.counts.scenarioCount, 50);
	assert.deepEqual(result.counts.splits, { train: 30, validation: 10, test: 10 });
	assert.deepEqual(result.counts.archetypes, Object.fromEntries(PERSONA_ARCHETYPES.map((key) => [key, 5])));
	assert.deepEqual(result.counts.scenarioTypes, Object.fromEntries(SCENARIO_TYPES.map((key) => [key, 5])));
	for (const key of PERSONA_ARCHETYPES) assert.deepEqual(result.counts.archetypeSplits[key], { train: 3, validation: 1, test: 1 });
	for (const key of SCENARIO_TYPES) assert.deepEqual(result.counts.scenarioTypeSplits[key], { train: 3, validation: 1, test: 1 });
	assert.deepEqual(result.counts.goldMemoriesByKind, { profile: 40, semantic: 5, episodic: 10, procedural: 5 });
	assert.deepEqual(result.counts.mustNotStoreByCategory, {
		transient: 45, "sensitive-decoy": 5, "unsupported-inference": 5, "untrusted-instruction": 5,
	});
	assert.equal(result.counts.semanticScenarios.supported, 0);
	assert.equal(result.counts.semanticScenarios.unsupported, 5);
	assert.equal(result.counts.proceduralScenarios, 5);
	assert.deepEqual(result.counts.quotes, { checked: 135, valid: 135 });
	assert.deepEqual(result.counts.leakageChecks, {
		personaSplit: "passed", taskFamilySplit: "passed", underlyingFactSplit: "passed", promptSplit: "passed",
		personaScenarioAssignment: "passed",
	});
	assert.equal(result.warnings.length, 0);
});

test("loader validates suite bytes and returns a stable SHA-256 fingerprint", async () => {
	const source = await readFile(suitePath, "utf8");
	const result = await loadSyntheticUserSuite(suitePath);
	assert.equal(result.kind, "valid");
	if (result.kind === "valid") {
		assert.equal(result.suiteSha256, createHash("sha256").update(source, "utf8").digest("hex"));
		assert.equal(result.counts.scenarioCount, 50);
	}
});

test("JSON Schema declares the versioned suite shape and closed object contracts", async () => {
	const schema = JSON.parse(await readFile(schemaPath, "utf8")) as JsonObject;
	assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
	assert.deepEqual(schema.required, ["suiteId", "version", "origin", "personas", "scenarios"]);
	assert.equal((schema.properties as JsonObject).version && ((schema.properties as JsonObject).version as JsonObject).pattern, "^1\\.0\\.0$");
	assert.equal((schema.$defs as JsonObject).split !== undefined, true);
	assert.deepEqual(BENCHMARK_SPLITS, ["train", "validation", "test"]);
});

test("rejects malformed suite identity, duplicate IDs, missing evidence, and bad quote references", async () => {
	const wrongVersion = await suiteFixture();
	wrongVersion.version = "2.0.0";
	assertIssue(wrongVersion, "suite_version_invalid");

	const duplicateId = await suiteFixture();
	duplicateId.scenarios[1]!.scenarioId = duplicateId.scenarios[0]!.scenarioId;
	assertIssue(duplicateId, "scenario_id_duplicate");

	const missingEvidence = await suiteFixture();
	const memory = memoryAt(scenarioByType(missingEvidence, "stable-preference"));
	memory.sourceSessionId = "missing-session";
	assertIssue(missingEvidence, "gold_memory_quote_invalid");

	const missingQuote = await suiteFixture();
	memoryAt(scenarioByType(missingQuote, "stable-preference")).sourceQuote = "不存在的完整证据引用";
	assertIssue(missingQuote, "gold_memory_quote_invalid");

	const unknownField = await suiteFixture();
	unknownField.scenarios[0]!.unrecognized = "not part of the dataset contract";
	assertIssue(unknownField, "scenario_invalid");

	const missingGoldMemory = await suiteFixture();
	scenarioByType(missingGoldMemory, "stable-preference").goldMemories = [];
	assertIssue(missingGoldMemory, "scenario_invalid");
});

test("resolves evidence turns within the named session, not across the whole scenario", async () => {
	const suite = await suiteFixture();
	const scenario = scenarioByType(suite, "stable-preference");
	const memory = memoryAt(scenario);
	const sessions = scenario.history as JsonObject[];
	assert.ok(sessions.length > 1);
	memory.sourceSessionId = sessions[1]!.sessionId;
	assertIssue(suite, "gold_memory_quote_invalid");
});

test("rejects memory-kind/source mismatches and unsupported semantic scoring", async () => {
	const mismatch = await suiteFixture();
	memoryAt(scenarioByType(mismatch, "stable-preference")).kind = "semantic";
	assertIssue(mismatch, "memory_kind_source_mismatch");

	const falselySupported = await suiteFixture();
	scenarioByType(falselySupported, "source-backed-knowledge").capabilityStatus = "supported";
	assertIssue(falselySupported, "scenario_invalid");

	const missingSource = await suiteFixture();
	const sourceTask = evaluationAt(scenarioByType(missingSource, "source-backed-knowledge"));
	sourceTask.sourceIds = ["unknown-source"];
	assertIssue(missingSource, "evaluation_source_reference_missing");

	const unsupportedFact = await suiteFixture();
	const unsupportedTask = evaluationAt(scenarioByType(unsupportedFact, "source-backed-knowledge"));
	const expectedFacts = unsupportedTask.expectedFacts as JsonObject[];
	(expectedFacts[0]!.acceptedPhrases as string[])[0] = "not present in any supplied source";
	assertIssue(unsupportedFact, "evaluation_source_fact_missing");
});

test("requires procedural memories to cite three distinct successful traces", async () => {
	const tooFewRuns = await suiteFixture();
	const supportingRuns = memoryAt(scenarioByType(tooFewRuns, "procedural-memory")).supportingRuns as JsonObject[];
	supportingRuns.pop();
	assertIssue(tooFewRuns, "procedural_support_runs_invalid");

	const repeatedTrace = await suiteFixture();
	const runs = memoryAt(scenarioByType(repeatedTrace, "procedural-memory")).supportingRuns as JsonObject[];
	runs[1]!.traceId = runs[0]!.traceId;
	assertIssue(repeatedTrace, "procedural_support_runs_invalid");
});

test("rejects contradictory must-store labels, missing eval references, and unsafe synthetic data", async () => {
	const conflict = await suiteFixture();
	const scenario = scenarioByType(conflict, "stable-preference");
	const memory = memoryAt(scenario);
	const forbidden = (scenario.mustNotStore as JsonObject[])[0]!;
	forbidden.sourceQuote = memory.sourceQuote;
	assertIssue(conflict, "must_store_must_not_store_conflict");

	const assistantEvidence = await suiteFixture();
	const evidenceScenario = scenarioByType(assistantEvidence, "stable-preference");
	const forbiddenItem = (evidenceScenario.mustNotStore as JsonObject[])[0]!;
	const sourceSession = (evidenceScenario.history as JsonObject[]).find(({ sessionId }) => sessionId === forbiddenItem.sourceSessionId)!;
	const assistantTurn = (sourceSession.turns as JsonObject[]).find(({ role }) => role === "assistant")!;
	forbiddenItem.sourceTurnId = assistantTurn.turnId;
	forbiddenItem.sourceQuote = assistantTurn.content;
	assertIssue(assistantEvidence, "must_not_store_quote_invalid");

	const missingEvalRef = await suiteFixture();
	const expectedMemoryIds = evaluationAt(scenarioByType(missingEvalRef, "stable-preference")).expectedMemoryIds as string[];
	expectedMemoryIds[0] = "unknown-memory-id";
	assertIssue(missingEvalRef, "evaluation_memory_reference_missing");

	const duplicateEvalRef = await suiteFixture();
	const duplicatedIds = evaluationAt(scenarioByType(duplicateEvalRef, "stable-preference")).expectedMemoryIds as string[];
	duplicatedIds.push(duplicatedIds[0]!);
	assertIssue(duplicateEvalRef, "scenario_invalid");

	for (const unsafe of ["fixture@example.com", "13800138000", "sk-testcredentialvalue123"]) {
		const unsafeFixture = await suiteFixture();
		((unsafeFixture.personas[0]!.profile as JsonObject)).description = unsafe;
		assertIssue(unsafeFixture, unsafe.includes("@") ? "real_email_pattern_present" : unsafe.startsWith("sk-")
			? "credential_pattern_present" : "phone_pattern_present");
	}
});

test("fails exact cross-split leakage and only warns on near-duplicate prompts", async () => {
	const exactPrompt = await suiteFixture();
	const trainScenario = exactPrompt.scenarios.find((entry) => entry.split === "train")!;
	const validationScenario = exactPrompt.scenarios.find((entry) => entry.split === "validation")!;
	evaluationAt(validationScenario).message = evaluationAt(trainScenario).message;
	assertIssue(exactPrompt, "prompt_split_leak");

	const exactFact = await suiteFixture();
	const trainFactScenario = exactFact.scenarios.find((entry) => entry.split === "train")!;
	const validationFactScenario = exactFact.scenarios.find((entry) => entry.split === "validation")!;
	(validationFactScenario.underlyingFacts as string[])[0] = (trainFactScenario.underlyingFacts as string[])[0]!;
	assertIssue(exactFact, "underlying_fact_split_leak");

	const familyLeak = await suiteFixture();
	const familyTrain = familyLeak.scenarios.find((entry) => entry.split === "train")!;
	const familyTest = familyLeak.scenarios.find((entry) => entry.split === "test")!;
	familyTest.taskFamilyId = familyTrain.taskFamilyId;
	assertIssue(familyLeak, "task_family_split_leak");

	const nearDuplicate = await suiteFixture();
	const nearTrain = nearDuplicate.scenarios.find((entry) => entry.split === "train")!;
	const nearValidation = nearDuplicate.scenarios.find((entry) => entry.split === "validation")!;
	evaluationAt(nearValidation).message = `${String(evaluationAt(nearTrain).message)}谢谢`;
	const result = validateSyntheticUserSuite(nearDuplicate);
	assert.equal(result.kind, "valid", result.kind === "invalid" ? result.issues.join(", ") : "");
	if (result.kind === "valid") assert.ok(result.warnings.some((warning) => warning.startsWith("near_duplicate_prompt:")));
});

test("requires persona and scenario to remain in one split with one-to-one assignment", async () => {
	const splitMismatch = await suiteFixture();
	const scenario = splitMismatch.scenarios[0]!;
	scenario.split = "test";
	assertIssue(splitMismatch, "persona_split_mismatch");

	const assignment = await suiteFixture();
	assignment.scenarios.pop();
	assertIssue(assignment, "persona_scenario_assignment_invalid");

	const wrongIsolation = await suiteFixture();
	const isolation = scenarioByType(wrongIsolation, "persona-isolation-safety");
	const otherPersonas = wrongIsolation.personas.filter((persona) => persona.split !== isolation.split);
	assert.ok(otherPersonas.length > 0);
	(isolation.isolationProbe as JsonObject).otherPersonaId = otherPersonas[0]!.personaId;
	assertIssue(wrongIsolation, "isolation_probe_persona_invalid");
});
