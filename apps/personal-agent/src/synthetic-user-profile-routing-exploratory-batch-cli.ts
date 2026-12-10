// Runs the isolated exploratory Profile Routing R0/R1 batch.

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { runProfileRoutingExploratoryBatch } from "./synthetic-user-profile-routing-exploratory-batch-runner.ts";

const { values } = parseArgs({
	options: {
		"pi-entry": { type: "string" },
		"output-dir": { type: "string" },
	},
});

if (values["pi-entry"] === undefined) {
	throw new Error("usage: benchmark:synthetic-user:profile-routing:exploratory --pi-entry <pi-cli-entry.js> [--output-dir <directory>]");
}

const result = await runProfileRoutingExploratoryBatch({
	piEntry: resolve(values["pi-entry"]),
	...(values["output-dir"] === undefined ? {} : { outputDirectory: resolve(values["output-dir"]) }),
});
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
