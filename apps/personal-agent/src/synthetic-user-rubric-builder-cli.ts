// Builds the pending-review rubrics from the physical Validation split and Addendum only.

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { validateProfileRoutingAddendum } from "./synthetic-user-profile-routing-addendum.ts";
import { buildSyntheticUserRubrics } from "./synthetic-user-rubric-builder.ts";
import { loadSyntheticUserSplit } from "./synthetic-user-suite-loader.ts";

const validationUrl = new URL("../benchmarks/synthetic-user/synthetic-user-suite.validation.v1.json", import.meta.url);
const addendumUrl = new URL("../benchmarks/synthetic-user/profile-routing-addendum.v1.json", import.meta.url);
const memoryRubricUrl = new URL("../benchmarks/synthetic-user/memory-gold-rubric.v1.json", import.meta.url);
const answerRubricUrl = new URL("../benchmarks/synthetic-user/answer-quality-rubric.v1.json", import.meta.url);
const loaded = await loadSyntheticUserSplit(fileURLToPath(validationUrl), "validation");
if (loaded.kind === "invalid") throw new Error("synthetic_user_validation_split_invalid:" + loaded.issues.join(","));
const addendumSource = await readFile(addendumUrl, "utf8");
const addendumValidation = validateProfileRoutingAddendum(JSON.parse(addendumSource) as unknown);
if (addendumValidation.kind === "invalid") throw new Error("profile_routing_addendum_invalid:" + addendumValidation.issues.join(","));
const rubrics = buildSyntheticUserRubrics(
	loaded.suite,
	loaded.suiteSha256,
	addendumValidation.addendum,
	createHash("sha256").update(addendumSource, "utf8").digest("hex"),
);
await writeFile(memoryRubricUrl, JSON.stringify(rubrics.memoryGold, null, 2) + "\n", "utf8");
await writeFile(answerRubricUrl, JSON.stringify(rubrics.answerQuality, null, 2) + "\n", "utf8");
process.stdout.write(JSON.stringify({
	status: "pending_human_review",
	validationScenarioCount: loaded.counts.scenarioCount,
	addendumScenarioCount: addendumValidation.addendum.scenarios.length,
	memoryAtomicFactCount: rubrics.memoryGold.atomicFacts.length,
	answerScenarioCount: rubrics.answerQuality.scenarios.length,
	files: ["memory-gold-rubric.v1.json", "answer-quality-rubric.v1.json"],
}, null, 2) + "\n");
