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
		assert.equal(valid.counts.expectedFacts, fixture.suite.cases.reduce((total, task) => total + task.expectedFacts.length, 0));
		assert.equal(valid.counts.evidenceAnnotations,
			fixture.suite.cases.reduce((total, task) => total + task.expectedFacts.reduce((facts, fact) => facts + fact.evidence.length, 0), 0));
		assert.deepEqual(valid.counts.splits, { train: 60, validation: 20, test: 20 });
		assert.equal(valid.snapshots.length, 2);
		assert.equal(valid.sources.length, 2);
		const cliPath = fileURLToPath(new URL("../src/agent-task-validation-cli.ts", import.meta.url));
		const cliOutput = execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", cliPath,
			"--suite", suitePath, ...fixture.projects.flatMap(({ id, directory }) => ["--source", `${id}=${directory}`])],
		{ encoding: "utf8" });
		const cliReport = JSON.parse(cliOutput) as { valid: boolean; suite: { cases: number }; sources: unknown[] };
		assert.equal(cliReport.valid, true);
		assert.equal(cliReport.suite.cases, 100);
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

		const invalidSuite = structuredClone(fixture.suite);
		invalidSuite.cases[0]!.split = "validation";
		const invalid = validateAgentTaskRepositorySuite(invalidSuite);
		assert.equal(invalid.kind, "invalid");
		if (invalid.kind === "invalid") assert.ok(invalid.issues.includes("split_count_invalid:train"));

		const variableCounts = structuredClone(fixture.suite);
		const variableFact = variableCounts.cases[0]!.expectedFacts[0]!;
		variableCounts.cases[0]!.expectedFacts = [variableFact];
		variableFact.evidence = [variableFact.evidence[0]!];
		const variableCountValidation = validateAgentTaskRepositorySuite(variableCounts);
		assert.equal(variableCountValidation.kind, "valid");
		if (variableCountValidation.kind === "valid") assert.equal(variableCountValidation.counts.expectedFacts, 293);

		const familyLeak = structuredClone(fixture.suite);
		familyLeak.cases[30]!.taskFamilyId = familyLeak.cases[0]!.taskFamilyId;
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
				taskFamilyId: `${projectId}-family-${Math.floor(index / 5)}`,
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
