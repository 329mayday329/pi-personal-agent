// Verifies evidence review gating and task-family similarity reporting.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { validateAgentTaskRepositorySuite, type AgentTaskRepositorySuite } from "../src/agent-task-benchmark-config.ts";
import {
	analyzeAgentTaskSimilarity,
	auditEvidenceReview,
	classifyEvidenceKind,
	createEvidenceReviewRows,
	type EvidenceReviewManifest,
} from "../src/agent-task-quality-audit.ts";

test("requires complete verified evidence before freezing the test split", () => {
	const suite = suiteFixture();
	const records = createEvidenceReviewRows(suite).map((record) => ({
		...record,
		status: "verified" as const,
		supportAssessment: "supports" as const,
		reviewNote: "第3行源码“ttlSeconds = 60;”支持事实“cache TTL is 60 seconds”中的数值部分。",
	}));
	const manifest: EvidenceReviewManifest = {
		suiteId: suite.id,
		suiteVersion: suite.version,
		reviewMethod: "single-pass manual comparison against the pinned source line and neighboring code",
		testSplitFrozen: true,
		records,
	};

	const valid = auditEvidenceReview(suite, manifest);
	assert.equal(valid.kind, "valid");
	if (valid.kind !== "valid") return;
	assert.equal(valid.testSplitStatus, "frozen");
	assert.equal(valid.counts.expectedRecords, 1);
	assert.equal(valid.counts.verified, 1);
	assert.equal(valid.counts.testExpectedRecords, 1);
	assert.equal(valid.counts.testVerifiedRecords, 1);
});

test("requires verified review notes to identify the source line and supported fact", () => {
	const suite = suiteFixture();
	const record = createEvidenceReviewRows(suite)[0]!;
	const invalid = auditEvidenceReview(suite, {
		suiteId: suite.id,
		suiteVersion: suite.version,
		reviewMethod: "manual comparison",
		testSplitFrozen: false,
		records: [{ ...record, status: "verified", supportAssessment: "supports", reviewNote: "Verified against the pinned source." }],
	});

	assert.equal(invalid.kind, "invalid");
	if (invalid.kind === "invalid") {
		assert.ok(invalid.issues.includes("verified_evidence_review_note_not_specific:cache-ttl"));
	}
});

test("does not allow contradictory evidence to be marked verified", () => {
	const suite = suiteFixture();
	const record = createEvidenceReviewRows(suite)[0]!;
	const invalid = auditEvidenceReview(suite, {
		suiteId: suite.id,
		suiteVersion: suite.version,
		reviewMethod: "manual comparison",
		testSplitFrozen: false,
		records: [{
			...record,
			status: "verified",
			supportAssessment: "contradicts",
			reviewNote: "The source condition contradicts the fact.",
		}],
	});

	assert.equal(invalid.kind, "invalid");
	if (invalid.kind === "invalid") {
		assert.ok(invalid.issues.includes("verified_evidence_not_supported:cache-ttl"));
	}
});

test("blocks a frozen test split when any evidence review record is missing", () => {
	const suite = suiteFixture();
	const invalid = auditEvidenceReview(suite, {
		suiteId: suite.id,
		suiteVersion: suite.version,
		reviewMethod: "manual comparison",
		testSplitFrozen: true,
		records: [],
	});

	assert.equal(invalid.kind, "invalid");
	if (invalid.kind === "invalid") {
		assert.ok(invalid.issues.includes("review_record_missing:shortlink-main:cache-family:cache-ttl"));
		assert.ok(invalid.issues.includes("test_split_cannot_freeze_with_unverified_evidence"));
	}
});

test("separates documentation evidence from implementation evidence", () => {
	assert.equal(classifyEvidenceKind("README.md", "The architecture table says..."), "documentation");
	assert.equal(classifyEvidenceKind("src/CacheService.java", "ttlSeconds = 60;"), "implementation");
	assert.equal(classifyEvidenceKind("src/test/CacheServiceTest.java", "assertEquals(60, ttl);"), "test");
	assert.equal(classifyEvidenceKind("src/Graph.java", " * This comment describes the graph."), "documentation");
});

test("groups prompt variants by family and reports exact duplicates and split leaks", () => {
	const suite = suiteFixture();
	const report = analyzeAgentTaskSimilarity(suite);

	assert.equal(report.promptCount, 2);
	assert.equal(report.uniqueScoringRuleCount, 1);
	assert.equal(report.taskFamilyCount, 1);
	assert.equal(report.promptVariantGroups, 1);
	assert.equal(report.promptVariantPairs, 1);
	assert.equal(report.nearPromptPairCount, 1);
	assert.equal(report.exactPromptDuplicatePairs.length, 0);
	assert.deepEqual(report.hardFailures, []);

	const inconsistentScoringRule = structuredClone(suite);
	inconsistentScoringRule.cases[1]!.successThreshold = 80;
	const inconsistentReport = analyzeAgentTaskSimilarity(inconsistentScoringRule);
	assert.equal(inconsistentReport.uniqueScoringRuleCount, 2);
	assert.equal(inconsistentReport.inconsistentPromptVariantRuleGroups, 1);
	assert.ok(inconsistentReport.hardFailures.includes("prompt_variant_scoring_rule_mismatch:cache-family"));

	const leaked = structuredClone(suite);
	leaked.cases[1]!.split = "train";
	const leakedReport = analyzeAgentTaskSimilarity(leaked);
	assert.ok(leakedReport.hardFailures.includes("task_family_split_leak:cache-family"));
	assert.equal(leakedReport.crossSplitSimilarityAlertCount, 1);

	leaked.cases[1]!.prompt = leaked.cases[0]!.prompt;
	const duplicateReport = analyzeAgentTaskSimilarity(leaked);
	assert.equal(duplicateReport.exactPromptDuplicatePairs.length, 1);
	assert.ok(duplicateReport.hardFailures.includes("exact_prompt_duplicate"));
});

test("accepts variable fact and evidence counts in review manifests", () => {
	const suite = suiteFixture();
	const manifest: EvidenceReviewManifest = {
		suiteId: suite.id,
		suiteVersion: suite.version,
		reviewMethod: "manual comparison",
		testSplitFrozen: false,
		records: createEvidenceReviewRows(suite).map((record) => ({
			...record,
			status: "verified" as const,
			supportAssessment: "supports" as const,
			reviewNote: "第3行源码“ttlSeconds = 60;”支持事实“cache TTL is 60 seconds”中的数值部分。",
		})),
	};

	const result = auditEvidenceReview(suite, manifest);
	assert.equal(result.kind, "valid");
	if (result.kind !== "valid") return;
	assert.equal(result.counts.expectedRecords, 1);
	assert.equal(result.testSplitStatus, "eligible");
});

test("uses the RESULT_CHECKPOINTED branch for its invoke_model evidence", async () => {
	const rawSuite: unknown = JSON.parse(await readFile(new URL("../benchmarks/agent-task-repository-suite.v1.json", import.meta.url), "utf8"));
	const validation = validateAgentTaskRepositorySuite(rawSuite);
	assert.equal(validation.kind, "valid");
	if (validation.kind !== "valid") return;

	const recoveryFacts = validation.suite.cases
		.filter(({ projectId, taskFamilyId }) => projectId === "aftersale-flow-agent" &&
			(taskFamilyId === "lh-recovery-policy" || taskFamilyId === "lh-terminal-reconcile"))
		.flatMap(({ expectedFacts }) => expectedFacts.filter(({ acceptedPhrases }) =>
			acceptedPhrases.some((phrase) => phrase.includes("RESULT_CHECKPOINTED"))));
	assert.ok(recoveryFacts.length > 0);
	for (const fact of recoveryFacts) {
		assert.ok(fact.evidence.some(({ path, line, sourceText }) =>
			path === "apps/agent-runtime/app/graph_runtime/recovery.py" && line === 93 && sourceText === "invoke_model=False,"));
		assert.ok(!fact.evidence.some(({ path, line }) =>
			path === "apps/agent-runtime/app/graph_runtime/recovery.py" && line === 86));
	}
});

test("reports prompts, project units, scoring rules, and matched families separately", async () => {
	const rawSuite: unknown = JSON.parse(await readFile(new URL("../benchmarks/agent-task-repository-suite.v1.json", import.meta.url), "utf8"));
	const validation = validateAgentTaskRepositorySuite(rawSuite);
	assert.equal(validation.kind, "valid");
	if (validation.kind !== "valid") return;
	const distribution = analyzeAgentTaskSimilarity(validation.suite).distribution;

	assert.deepEqual(distribution.overall, {
		promptCount: 100,
		projectFamilyUnitCount: 50,
		uniqueScoringRuleCount: 50,
		matchedTaskFamilyCount: 25,
	});
	assert.deepEqual(distribution.bySplit.test, {
		promptCount: 20,
		projectFamilyUnitCount: 10,
		uniqueScoringRuleCount: 10,
		matchedTaskFamilyCount: 5,
	});
	assert.equal(distribution.byCategoryProjectSplit["single-file-analysis"]?.["shortlink-main"]?.train.projectFamilyUnitCount, 3);
	assert.equal(distribution.byCategoryProjectSplit["single-file-analysis"]?.["shortlink-main"]?.validation.projectFamilyUnitCount, 1);
	assert.equal(distribution.byCategoryProjectSplit["single-file-analysis"]?.["aftersale-flow-agent"]?.test.projectFamilyUnitCount, 1);
});

function suiteFixture(): AgentTaskRepositorySuite {
	const fact = {
		id: "cache-ttl",
		acceptedPhrases: ["cache TTL is 60 seconds"] as const,
		evidence: [{ path: "src/CacheService.java", line: 3, sourceText: "ttlSeconds = 60;" }] as const,
	};
	const requirement = {
		id: "cache-ttl-answer",
		acceptedPhrases: ["cache TTL is 60 seconds"] as const,
	};
	return {
		id: "quality-audit-test",
		version: "1.0.0",
		origin: "repository_snapshot",
		description: "Small typed fixture for quality audit tests",
		projects: [{
			id: "shortlink-main",
			revision: "a".repeat(40),
			sourceFingerprint: "b".repeat(64),
		}],
		cases: [
			{
				id: "shortlink-main-cache-family-01",
				taskFamilyId: "cache-family",
				projectId: "shortlink-main",
				taskKind: "repo-research",
				category: "single-file-analysis",
				difficulty: "basic",
				split: "test",
				revision: "a".repeat(40),
				prompt: "检查 cache TTL 的配置。",
				constraints: [],
				expectedFacts: [fact],
				requiredElements: [requirement],
				successThreshold: 75,
			},
			{
				id: "shortlink-main-cache-family-02",
				taskFamilyId: "cache-family",
				projectId: "shortlink-main",
				taskKind: "repo-research",
				category: "single-file-analysis",
				difficulty: "basic",
				split: "test",
				revision: "a".repeat(40),
				prompt: "请检查 cache TTL 的配置。",
				constraints: [],
				expectedFacts: [fact],
				requiredElements: [requirement],
				successThreshold: 75,
			},
		],
	};
}
