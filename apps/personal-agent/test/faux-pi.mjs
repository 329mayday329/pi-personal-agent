// A subprocess fixture that persists stdin messages by the Pi CLI session ID.

import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";

const { values } = parseArgs({
	options: {
		print: { type: "boolean" },
		"session-id": { type: "string" },
		"session-dir": { type: "string" },
		"no-tools": { type: "boolean" },
		"no-extensions": { type: "boolean" },
		"no-mcp": { type: "boolean" },
		"no-skills": { type: "boolean" },
		"no-prompt-templates": { type: "boolean" },
		"no-context-files": { type: "boolean" },
		"append-system-prompt": { type: "string" },
	},
});

if (process.env.PERSONAL_AGENT_TOKEN) throw new Error("Gateway credential reached the fixture");
const log = join(values["session-dir"], `${values["session-id"]}.jsonl`);
await appendFile(log, `${JSON.stringify(await text(process.stdin))}\n`);
const history = (await readFile(log, "utf8")).trimEnd().split("\n").map(JSON.parse);
console.log(history.join(" → "));
if (values["append-system-prompt"]) console.log(values["append-system-prompt"]);
