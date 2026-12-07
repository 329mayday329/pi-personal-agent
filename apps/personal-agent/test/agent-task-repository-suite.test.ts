// Verifies repository suite integrity checks with disposable Git repositories.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	validateAgentTaskRepositorySuite,
	type AgentTaskRepositoryProject,
	type AgentTaskRepositorySuite,
} from "../src/agent-task-benchmark-config.ts";
import type { TaskEvidence, TaskFact } from "../src/agent-task-evaluator.ts";
import { loadAgentTaskRepositorySuite } from "../src/agent-task-suite-loader.ts";
import { selectAgentTaskBenchmarkSuite } from "../src/agent-task-suite-selection.ts";

const PROJECT_IDS = ["shortlink-main", "aftersale-flow-agent"] as const;
const CATEGORIES = [
	"single-file-analysis", "cross-module-call-chain", "architecture-analysis", "multi-step-debugging", "long-horizon-recovery",
] as const;

test("validates repository suite counts, clean source pins, and golden evidence", async () => {
	const root = await mkdtemp(join(tmpdir(), "agent-task-suite-"));
	try {
		const fixture = await createFixture(root);
		const suitePath = join(root, "suite.json");
		const sources = new Map(fixture.projects.map(({ id, directory }) => [id, directory]));
		await writeFile(suitePath, JSON.stringify(fixture.suite), "utf8");

		const valid = await loadAgentTaskRepositorySuite(suitePath, sources);
		assert.equal(valid.kind, "valid", valid.kind === "invalid" ? valid.issues.join(", ") : undefined);
		if (valid.kind !== "valid") return;
		assert.equal(valid.suiteSha256, createHash("sha256").update(await readFile(suitePath, "utf8"), "utf8").digest("hex"));
		assert.equal(valid.counts.expectedFacts, fixture.suite.cases.reduce((total, task) => total + task.expectedFacts.length, 0));
		assert.equal(valid.counts.evidenceAnnotations,
			fixture.suite.cases.reduce((total, task) => total + task.expectedFacts.reduce((facts, fact) => facts + fact.evidence.length, 0), 0));
		assert.deepEqual(valid.counts.splits, { train: 60, validation: 20, test: 20 });
		assert.equal(valid.snapshots.length, 2);
		assert.equal(valid.sources.length, 2);
		const repositorySelection = await selectAgentTaskBenchmarkSuite(suitePath,
			fixture.projects.map(({ id, directory }) => `${id}=${directory}`));
		assert.equal(repositorySelection.kind, "valid");
		if (repositorySelection.kind === "valid" && repositorySelection.origin === "repository_snapshot") {
			assert.equal(repositorySelection.suiteSha256, valid.suiteSha256);
			assert.equal(repositorySelection.sources.filter(({ status }) => status === "valid").length, 2);
		}
		const cliPath = fileURLToPath(new URL("../src/agent-task-validation-cli.ts", import.meta.url));
		const cliOutput = execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", cliPath,
			"--suite", suitePath, ...fixture.projects.flatMap(({ id, directory }) => ["--source", `${id}=${directory}`])],
		{ encoding: "utf8" });
		const cliReport = JSON.parse(cliOutput) as { valid: boolean; suite: { cases: number }; warnings: string[]; sources: unknown[] };
		assert.equal(cliReport.valid, true);
		assert.equal(cliReport.suite.cases, 100);
		assert.ok(cliReport.warnings.includes("target_matched_task_families_not_met:actual=0:target=25"));
		assert.equal(cliReport.sources.length, 2);
		const simulated = await selectAgentTaskBenchmarkSuite(undefined, []);
		assert.equal(simulated.kind, "valid");
		if (simulated.kind === "valid") {
			assert.equal(simulated.suite.cases.length, 6);
			const simulatedAnswerPath = join(root, "simulated-answers.json");
			await writeFile(simulatedAnswerPath, JSON.stringify({
				suiteId: simulated.suite.id,
				suiteVersion: simulated.suite.version,
				split: "test",
				runId: "simulated-offline-test",
				provider: "manual",
				model: "reviewed-answer",
				profileVersion: null,
				answers: [],
			}), "utf8");
			const evaluationCliPath = fileURLToPath(new URL("../src/agent-task-evaluation-cli.ts", import.meta.url));
			const simulatedOutput = execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", evaluationCliPath,
				simulatedAnswerPath], { encoding: "utf8" });
			const simulatedReport = JSON.parse(simulatedOutput) as {
				metadata: { suiteOrigin: string };
				summary: { cases: number };
			};
			assert.equal(simulatedReport.metadata.suiteOrigin, "simulated");
			assert.equal(simulatedReport.summary.cases, 2);
		}

		const answerPath = join(root, "answers.json");
		const testCase = fixture.suite.cases.find(({ split }) => split === "test");
		assert.ok(testCase);
		await writeFile(answerPath, JSON.stringify({
			suiteId: fixture.suite.id,
			suiteVersion: fixture.suite.version,
			split: "test",
			runId: "offline-test",
			provider: "manual",
			model: "reviewed-answer",
			profileVersion: null,
			answers: [{ caseId: testCase.id, answer: "" }],
		}), "utf8");
		const evaluationCliPath = fileURLToPath(new URL("../src/agent-task-evaluation-cli.ts", import.meta.url));
		const evaluationOutput = execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", evaluationCliPath,
			"--suite", suitePath, ...fixture.projects.flatMap(({ id, directory }) => ["--source", `${id}=${directory}`]),
			answerPath], { encoding: "utf8" });
		const evaluationReport = JSON.parse(evaluationOutput) as {
			metadata: { suiteOrigin: string };
			summary: { cases: number; notRun: number };
		};
		assert.equal(evaluationReport.metadata.suiteOrigin, "repository_snapshot");
		assert.equal(evaluationReport.summary.cases, 20);
		assert.equal(evaluationReport.summary.notRun, 19);

		const emptyProjectSplit = structuredClone(fixture.suite);
		emptyProjectSplit.cases = emptyProjectSplit.cases.filter(({ projectId, split }) => projectId !== "shortlink-main" || split !== "test");
		const invalidEmptySplit = validateAgentTaskRepositorySuite(emptyProjectSplit);
		assert.equal(invalidEmptySplit.kind, "invalid");
		if (invalidEmptySplit.kind === "invalid") {
			assert.ok(invalidEmptySplit.issues.includes("required_project_split_empty:shortlink-main:test"));
		}

		const variableCounts = structuredClone(fixture.suite);
		const variableFact = variableCounts.cases[0]!.expectedFacts[0]!;
		variableCounts.cases[0]!.expectedFacts = [variableFact];
		variableFact.evidence = [variableFact.evidence[0]!];
		const variableCountValidation = validateAgentTaskRepositorySuite(variableCounts);
		assert.equal(variableCountValidation.kind, "valid");
		if (variableCountValidation.kind === "valid") assert.equal(variableCountValidation.counts.expectedFacts, 293);

		const familyLeak = structuredClone(fixture.suite);
		familyLeak.cases[30]!.taskFamilyId = familyLeak.cases[0]!.taskFamilyId;
		familyLeak.cases[30]!.split = "validation";
		const leaked = validateAgentTaskRepositorySuite(familyLeak);
		assert.equal(leaked.kind, "invalid");
		if (leaked.kind === "invalid") assert.ok(leaked.issues.includes(`task_family_split_leak:${familyLeak.cases[0]!.taskFamilyId}`));

		const missingFamilyId = structuredClone(fixture.suite);
		missingFamilyId.cases[0]!.taskFamilyId = "";
		assert.equal(validateAgentTaskRepositorySuite(missingFamilyId).kind, "invalid");

		const staleSuite = structuredClone(fixture.suite);
		staleSuite.cases[0]!.expectedFacts[0]!.evidence[0]!.sourceText = "missing-source-text";
		await writeFile(suitePath, JSON.stringify(staleSuite), "utf8");
		const stale = await loadAgentTaskRepositorySuite(suitePath, sources);
		assert.equal(stale.kind, "invalid");
		if (stale.kind === "invalid") assert.ok(stale.issues.some((issue) => issue.startsWith("evidence_text_stale:")));

		const mismatchedFingerprint = structuredClone(fixture.suite);
		mismatchedFingerprint.projects[0]!.sourceFingerprint = "0".repeat(64);
		await writeFile(suitePath, JSON.stringify(mismatchedFingerprint), "utf8");
		const mismatch = await loadAgentTaskRepositorySuite(suitePath, sources);
		assert.equal(mismatch.kind, "invalid");
		if (mismatch.kind === "invalid") {
			assert.ok(mismatch.issues.includes("source_snapshot_invalid:shortlink-main:fingerprint_mismatch"));
			assert.equal(mismatch.sources.find(({ projectId }) => projectId === "shortlink-main")?.status, "invalid");
			const shortlink = mismatch.sources.find(({ projectId }) => projectId === "shortlink-main");
			assert.ok(shortlink?.status === "invalid" && shortlink.actualFingerprint !== undefined);
		}

		const projectDirectory = fixture.projects[0]!.directory;
		await writeFile(join(projectDirectory, "src", "evidence.txt"), "modified\n", "utf8");
		const dirty = await loadAgentTaskRepositorySuite(suitePath, sources);
		assert.equal(dirty.kind, "invalid");
		if (dirty.kind === "invalid") assert.ok(dirty.issues.includes("source_snapshot_invalid:shortlink-main:working_tree_dirty"));
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("treats benchmark target counts as warnings while accepting a smaller valid suite", () => {
	const result = validateAgentTaskRepositorySuite(smallSuite());
	assert.equal(result.kind, "valid");
	if (result.kind !== "valid") return;
	assert.ok(result.warnings.includes("target_count_not_met:suite:actual=60:target=100"));
	assert.ok(result.warnings.includes("target_count_not_met:shortlink-main:actual=30:target=50"));
	assert.ok(result.warnings.includes("target_split_count_not_met:shortlink-main:train:actual=10:target=30"));
	assert.ok(result.warnings.includes("target_project_family_units_not_met:actual=30:target=50"));
});

test("reports category coverage warnings instead of rejecting missing categories", () => {
	const suite = smallSuite();
	suite.cases = suite.cases.filter(({ category }) => category !== "architecture-analysis");
	const result = validateAgentTaskRepositorySuite(suite);
	assert.equal(result.kind, "valid");
	if (result.kind === "valid") {
		assert.ok(result.warnings.includes("target_category_count_not_met:architecture-analysis:actual=0:target=20"));
	}
});

test("keeps empty project splits and task-family leaks as hard failures", () => {
	const emptySplit = smallSuite();
	emptySplit.cases = emptySplit.cases.filter(({ split }) => split !== "test");
	const emptyResult = validateAgentTaskRepositorySuite(emptySplit);
	assert.equal(emptyResult.kind, "invalid");
	if (emptyResult.kind === "invalid") {
		assert.ok(emptyResult.issues.includes("required_split_empty:test"));
		assert.ok(emptyResult.issues.includes("required_project_split_empty:shortlink-main:test"));
	}

	const leaked = smallSuite();
	const movedFamily = "single-file-analysis-train";
	for (const task of leaked.cases) {
		if (task.taskFamilyId === movedFamily && task.projectId === "shortlink-main") task.split = "validation";
	}
	const leakedResult = validateAgentTaskRepositorySuite(leaked);
	assert.equal(leakedResult.kind, "invalid");
	if (leakedResult.kind === "invalid") assert.ok(leakedResult.issues.includes("task_family_split_leak:" + movedFamily));
});

test("keeps duplicate prompts, task IDs, and scoring-rule variants as hard failures", () => {
	const duplicateTaskId = smallSuite();
	duplicateTaskId.cases[1]!.id = duplicateTaskId.cases[0]!.id;
	const duplicateIdResult = validateAgentTaskRepositorySuite(duplicateTaskId);
	assert.equal(duplicateIdResult.kind, "invalid");
	if (duplicateIdResult.kind === "invalid") assert.ok(duplicateIdResult.issues.includes("case_ids_duplicate"));

	const duplicatePrompt = smallSuite();
	duplicatePrompt.cases[1]!.prompt = duplicatePrompt.cases[0]!.prompt;
	const duplicatePromptResult = validateAgentTaskRepositorySuite(duplicatePrompt);
	assert.equal(duplicatePromptResult.kind, "invalid");
	if (duplicatePromptResult.kind === "invalid") {
		assert.ok(duplicatePromptResult.issues.includes(`prompt_duplicate:${duplicatePrompt.cases[0]!.id}:${duplicatePrompt.cases[1]!.id}`));
	}

	const inconsistentVariant = smallSuite();
	inconsistentVariant.cases[1]!.successThreshold = 80;
	const variantResult = validateAgentTaskRepositorySuite(inconsistentVariant);
	assert.equal(variantResult.kind, "invalid");
	if (variantResult.kind === "invalid") {
		assert.ok(variantResult.issues.includes("prompt_variant_scoring_rule_mismatch:shortlink-main:single-file-analysis-train"));
	}
});

test("keeps invalid evidence and case revision mismatches as hard failures", () => {
	const invalidEvidence = smallSuite();
	invalidEvidence.cases[0]!.expectedFacts[0]!.evidence = [{
		...invalidEvidence.cases[0]!.expectedFacts[0]!.evidence[0]!,
		line: 0,
	}];
	const invalidEvidenceResult = validateAgentTaskRepositorySuite(invalidEvidence);
	assert.equal(invalidEvidenceResult.kind, "invalid");
	if (invalidEvidenceResult.kind === "invalid") assert.ok(invalidEvidenceResult.issues.includes("case_invalid:0"));

	const mismatchedRevision = smallSuite();
	mismatchedRevision.cases[0]!.revision = "f".repeat(40);
	const revisionResult = validateAgentTaskRepositorySuite(mismatchedRevision);
	assert.equal(revisionResult.kind, "invalid");
	if (revisionResult.kind === "invalid") {
		assert.ok(revisionResult.issues.includes(`case_revision_mismatch:${mismatchedRevision.cases[0]!.id}`));
	}
});

test("reports current v1 quantities without target-count warnings", async () => {
	const rawSuite: unknown = JSON.parse(await readFile(new URL("../benchmarks/agent-task-repository-suite.v1.json", import.meta.url), "utf8"));
	const result = validateAgentTaskRepositorySuite(rawSuite);
	assert.equal(result.kind, "valid");
	if (result.kind !== "valid") return;
	assert.equal(result.counts.matchedTaskFamilies, 25);
	assert.equal(result.counts.projectFamilyUnits, 50);
	assert.equal(result.counts.expectedFacts, 246);
	assert.equal(result.counts.evidenceAnnotations, 398);
	assert.equal(result.warnings.filter((warning) => warning.startsWith("target_count_not_met:") ||
		warning.startsWith("target_split_count_not_met:") || warning.startsWith("target_category_count_not_met:") ||
		warning.startsWith("target_matched_task_families_not_met:") || warning.startsWith("target_project_family_units_not_met:")).length, 0);
	assert.ok(result.warnings.includes("target_difficulty_level_missing:basic:actual=0:target_min=1"));
	assert.ok(result.warnings.includes("target_difficulty_distribution_concentrated:advanced:actual=80%:target_max=75%"));
});

function smallSuite(): AgentTaskRepositorySuite & { cases: AgentTaskRepositorySuite["cases"][number][] } {
	const projects: AgentTaskRepositoryProject[] = PROJECT_IDS.map((id, index) => ({
		id,
		revision: String(index + 1).repeat(40),
		sourceFingerprint: String(index + 1).repeat(64),
	}));
	const cases: AgentTaskRepositorySuite["cases"][number][] = [];
	for (const project of projects) {
		for (const split of ["train", "validation", "test"] as const) {
			for (const [categoryIndex, category] of CATEGORIES.entries()) {
				const taskFamilyId = `${category}-${split}`;
				const factId = `${project.id}-${taskFamilyId}-fact`;
				const acceptedPhrase = `${project.id} ${taskFamilyId} fact`;
				const fact = {
					id: factId,
					acceptedPhrases: [acceptedPhrase] as const,
					evidence: [{ path: `src/${factId}.txt`, line: 1, sourceText: factId }],
				};
				for (const variant of ["01", "02"] as const) {
					cases.push({
						id: `${project.id}-${taskFamilyId}-${variant}`,
						taskFamilyId,
						projectId: project.id,
						taskKind: "repo-research",
						category,
						difficulty: categoryIndex < 2 ? "intermediate" : "advanced",
						split,
						revision: project.revision,
						prompt: `${project.id} ${split} ${category} variant ${variant}`,
						constraints: ["Use pinned evidence"],
						expectedFacts: [fact],
						requiredElements: [{ id: `${factId}-answer`, acceptedPhrases: [acceptedPhrase] }],
						successThreshold: 75,
					});
				}
			}
		}
	}
	return {
		id: "small-repository-suite",
		version: "1.0.0",
		origin: "repository_snapshot",
		description: "Small suite used to verify quantity warnings and hard failures",
		projects,
		cases,
	};
}

async function createFixture(root: string) {
	const projectSources: { id: string; directory: string; revision: string; sourceFingerprint: string }[] = [];
	const projects: AgentTaskRepositoryProject[] = [];
	const cases: AgentTaskRepositorySuite["cases"][number][] = [];
	let taskNumber = 0;
	let factNumber = 0;
	for (const projectId of PROJECT_IDS) {
		const directory = join(root, projectId);
		const evidenceLines: string[] = [];
		await mkdir(join(directory, "src"), { recursive: true });
		for (let index = 0; index < 50; index++) {
			const split = index < 30 ? "train" : index < 40 ? "validation" : "test";
			const factCount = taskNumber < 95 ? 3 : 2;
			const makeFact = (): TaskFact => {
				const evidenceCount = factNumber < 227 ? 3 : 2;
				const makeEvidence = (): TaskEvidence => {
					const sourceText = `evidence-${projectId}-${evidenceLines.length + 1}`;
					evidenceLines.push(sourceText);
					return { path: "src/evidence.txt", line: evidenceLines.length, sourceText };
				};
				const evidence: [TaskEvidence, ...TaskEvidence[]] = [makeEvidence()];
				for (let evidenceIndex = 1; evidenceIndex < evidenceCount; evidenceIndex++) evidence.push(makeEvidence());
				const fact = { id: `fact-${factNumber}`, acceptedPhrases: [`fact ${factNumber}`] as const, evidence };
				factNumber++;
				return fact;
			};
			const facts: [TaskFact, ...TaskFact[]] = [makeFact()];
			for (let factIndex = 1; factIndex < factCount; factIndex++) facts.push(makeFact());
			cases.push({
				id: `task-${taskNumber}`,
				taskFamilyId: `${projectId}-family-${index}`,
				projectId,
				taskKind: "repo-research",
				category: CATEGORIES[index % CATEGORIES.length],
				difficulty: "basic",
				split,
				revision: "0".repeat(40),
				prompt: `Task ${taskNumber}`,
				constraints: ["Use pinned source only"],
				expectedFacts: facts,
				requiredElements: [{ id: `requirement-${taskNumber}`, acceptedPhrases: [`task ${taskNumber}`] as const }],
				successThreshold: 80,
			});
			taskNumber++;
		}
		await writeFile(join(directory, "src", "evidence.txt"), `${evidenceLines.join("\n")}\n`, "utf8");
		git(directory, ["init"]);
		git(directory, ["config", "user.name", "Benchmark Test"]);
		git(directory, ["config", "user.email", "benchmark@example.invalid"]);
		git(directory, ["add", "src/evidence.txt"]);
		git(directory, ["commit", "-m", "fixture"]);
		const revision = git(directory, ["rev-parse", "HEAD"]).trim();
		const contents = await readFile(join(directory, "src", "evidence.txt"));
		const gitPath = "src/evidence.txt";
		const sourceFingerprint = createHash("sha256")
			.update(`${gitPath.length}:${gitPath}${contents.byteLength}:`).update(contents).digest("hex");
		projectSources.push({ id: projectId, directory, revision, sourceFingerprint });
		projects.push({ id: projectId, revision, sourceFingerprint });
		for (const task of cases.filter(({ projectId: id }) => id === projectId)) task.revision = revision;
	}
	const suite: AgentTaskRepositorySuite = {
		id: "agent-task-repository",
		version: "1.0.0",
		origin: "repository_snapshot",
		description: "Fixed real repository task set fixture",
		projects,
		cases,
	};
	return { projects: projectSources, suite };
}

function git(directory: string, args: readonly string[]): string {
	return execFileSync("git", ["-c", "core.excludesfile=", "-c", "core.autocrlf=false", "-c", "init.defaultBranch=main",
		"-C", directory, ...args], { encoding: "utf8" });
}
