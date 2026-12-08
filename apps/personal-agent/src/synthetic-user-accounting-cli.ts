// Writes a versioned ledger for the two frozen Synthetic User Benchmark artifacts.

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { accountSyntheticUserArtifact, createSyntheticUserAccountingLedger } from "./synthetic-user-accounting.ts";

const benchmarkDirectory = join(dirname(fileURLToPath(import.meta.url)), "../benchmarks/synthetic-user");
const artifacts = [
	["local-model-validation-results.v1.json", "legacy-pilot-v1"],
	["phase2.3-validation-results.v1.json", "phase2.3-validation-v1"],
] as const;
const accounted = [];
for (const [file, expectedFamily] of artifacts) {
	const bytes = await readFile(join(benchmarkDirectory, file));
	const sourceSha256 = createHash("sha256").update(bytes).digest("hex");
	const value: unknown = JSON.parse(bytes.toString("utf8"));
	const artifact = accountSyntheticUserArtifact(value, file, sourceSha256);
	if (artifact.artifactFamily !== expectedFamily) throw new Error(`synthetic_user_accounting_family_mismatch:${file}`);
	accounted.push(artifact);
}
const ledger = createSyntheticUserAccountingLedger(accounted);
const outputPath = join(benchmarkDirectory, "phase2.3.1-accounting.v1.json");
await writeFile(outputPath, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
process.stdout.write(`${JSON.stringify({ outputPath, artifacts: ledger.artifacts.map(({ artifactFamily, counts }) => ({ artifactFamily, counts })) }, null, 2)}\n`);
