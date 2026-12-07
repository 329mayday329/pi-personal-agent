// Writes the repository benchmark's evidence-review and similarity report.

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	analyzeAgentTaskSimilarity,
	auditEvidenceReview,
} from "./agent-task-quality-audit.ts";
import { validateAgentTaskRepositorySuite } from "./agent-task-benchmark-config.ts";

const suitePath = argument("--suite") ?? "benchmarks/agent-task-repository-suite.v1.json";
const reviewPath = argument("--review") ?? "benchmarks/agent-task-repository-suite.v1-evidence-review.json";
const outputPath = argument("--output") ?? "benchmarks/agent-task-repository-suite.v1-similarity.json";

const rawSuite: unknown = JSON.parse(await readFile(resolve(suitePath), "utf8"));
const suiteValidation = validateAgentTaskRepositorySuite(rawSuite);
if (suiteValidation.kind === "invalid") {
	throw new Error("Invalid repository task suite: " + suiteValidation.issues.join(", "));
}
const rawReview: unknown = JSON.parse(await readFile(resolve(reviewPath), "utf8"));
const evidenceReview = auditEvidenceReview(suiteValidation.suite, rawReview);
if (evidenceReview.kind === "invalid") {
	throw new Error("Invalid evidence review manifest: " + evidenceReview.issues.join(", "));
}
const similarity = analyzeAgentTaskSimilarity(suiteValidation.suite);
const report = {
	suiteId: suiteValidation.suite.id,
	suiteVersion: suiteValidation.suite.version,
	warnings: suiteValidation.warnings,
	evidenceReview: {
		testSplitStatus: evidenceReview.testSplitStatus,
		counts: evidenceReview.counts,
	},
	similarity,
};

await writeFile(resolve(outputPath), JSON.stringify(report, null, 2) + "\n", "utf8");
process.stdout.write(JSON.stringify({
	outputPath,
	warnings: suiteValidation.warnings,
	testSplitStatus: evidenceReview.testSplitStatus,
	evidenceRecords: evidenceReview.counts.expectedRecords,
	distribution: similarity.distribution,
	nearPromptPairCount: similarity.nearPromptPairCount,
	crossSplitSimilarityAlertCount: similarity.crossSplitSimilarityAlertCount,
	exactPromptDuplicateCount: similarity.exactPromptDuplicatePairs.length,
	hardFailures: similarity.hardFailures,
}, null, 2) + "\n");
if (similarity.hardFailures.length > 0) process.exitCode = 1;

function argument(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	if (value === undefined || value.startsWith("--")) throw new Error("Missing value for " + name);
	return value;
}
