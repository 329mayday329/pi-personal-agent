// Starts one explicitly selected exploratory Train, Validation, or Profile Routing batch.

import { parseArgs } from "node:util";
import { resolve } from "node:path";
import {
	createSyntheticUserValidationFreeze, runSyntheticUserExploratoryBatch,
	type SyntheticUserExploratoryScope,
} from "./synthetic-user-exploratory-batch-runner.ts";

const { values } = parseArgs({
	options: {
		scope: { type: "string" },
		"pi-entry": { type: "string" },
		"output-dir": { type: "string" },
		"train-result": { type: "string" },
		"freeze-file": { type: "string" },
	},
});

if (values.scope === "freeze-validation") {
	if (values["train-result"] === undefined || values["pi-entry"] === undefined) {
		throw new Error("usage: node src/synthetic-user-exploratory-batch-cli.ts --scope freeze-validation --train-result <train-results.json> --pi-entry <pi-cli-entry.js> [--output-dir <path>]");
	}
	const freeze = await createSyntheticUserValidationFreeze(
		values["train-result"], resolve(values["pi-entry"]),
		values["output-dir"] === undefined ? undefined : resolve(values["output-dir"]),
	);
	process.stdout.write(`${JSON.stringify(freeze, null, 2)}\n`);
} else {
	const scope = exploratoryScope(values.scope);
	if (scope === undefined || values["pi-entry"] === undefined) {
		throw new Error("usage: node src/synthetic-user-exploratory-batch-cli.ts --scope <train|validation> --pi-entry <pi-cli-entry.js> [--freeze-file <validation-freeze.json>] [--output-dir <path>]");
	}
	const result = await runSyntheticUserExploratoryBatch({
		scope,
		piEntry: resolve(values["pi-entry"]),
		...(values["output-dir"] === undefined ? {} : { outputDirectory: resolve(values["output-dir"]) }),
		...(values["freeze-file"] === undefined ? {} : { freezeFile: resolve(values["freeze-file"]) }),
	});
	process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

function exploratoryScope(value: string | undefined): SyntheticUserExploratoryScope | undefined {
	if (value === "train" || value === "validation") return value;
	return undefined;
}
