// Validates and fingerprints the versioned synthetic Profile Routing Addendum.

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { validateProfileRoutingAddendum } from "./synthetic-user-profile-routing-addendum.ts";

const addendumUrl = new URL("../benchmarks/synthetic-user/profile-routing-addendum.v1.json", import.meta.url);
const manifestUrl = new URL("../benchmarks/synthetic-user/profile-routing-addendum-manifest.v1.json", import.meta.url);
const source = await readFile(addendumUrl, "utf8");
const validation = validateProfileRoutingAddendum(JSON.parse(source) as unknown);
if (validation.kind === "invalid") throw new Error("profile_routing_addendum_invalid:" + validation.issues.join(","));
const manifest = {
	schemaVersion: "1.0.0",
	file: "profile-routing-addendum.v1.json",
	sha256: createHash("sha256").update(source, "utf8").digest("hex"),
	reviewStatus: validation.addendum.reviewStatus,
	scenarioCount: validation.addendum.scenarios.length,
	eligibleProfileScenarioCount: validation.addendum.scenarios.filter(({ eligibleForProfileRouting }) => eligibleForProfileRouting).length,
	productionRouterL0Count: validation.pairs.filter(({ r0Route }) => r0Route.level === "L0").length,
	profileOnlyL1Count: validation.pairs.filter(({ r1Route }) => r1Route.level === "L1" && r1Route.memoryKind === "profile").length,
	treatmentChangedPairCount: validation.pairs.filter(({ treatmentChanged }) => treatmentChanged).length,
};
await writeFile(manifestUrl, JSON.stringify(manifest, null, 2) + "\n", "utf8");
process.stdout.write(JSON.stringify(manifest, null, 2) + "\n");
