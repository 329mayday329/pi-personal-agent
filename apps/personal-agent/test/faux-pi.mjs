// A subprocess fixture that persists stdin messages by the Pi CLI session ID.

import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import install from "../src/pi-tools.mjs";
import { MEMORY_READ, MEMORY_SEARCH } from "../src/runtime-tools.ts";

const { values } = parseArgs({
	options: {
		print: { type: "boolean" },
		"session-id": { type: "string" },
		"session-dir": { type: "string" },
		"no-session": { type: "boolean" },
		provider: { type: "string" },
		model: { type: "string" },
		"no-tools": { type: "boolean" },
		extension: { type: "string" },
		tools: { type: "string" },
		"no-extensions": { type: "boolean" },
		"no-mcp": { type: "boolean" },
		"no-skills": { type: "boolean" },
		"no-prompt-templates": { type: "boolean" },
		"no-context-files": { type: "boolean" },
		"append-system-prompt": { type: "string" },
	},
});

if (process.env.PERSONAL_AGENT_TOKEN) throw new Error("Gateway credential reached the fixture");
const message = await text(process.stdin);
if (values["no-session"]) {
	if (values["session-id"] || values["session-dir"]) throw new Error("Expected an isolated prompt");
	if (message === "@delegate-read") {
		const call = registerTools();
		const read = await call("personal_repo_read", { path: "Delegate.py", startLine: 1, endLine: 1 });
		console.log(read.content[0].text);
	} else {
		if (!values["no-tools"]) throw new Error("Expected a tool-free experiment");
		console.log("isolated report");
	}
	process.send({
		kind: "model_usage", tokens: 25, costUsd: 0.01, billed: true, provider: values.provider,
		model: message === "unexpected model" ? "different-model" : values.model,
	});
	process.disconnect();
} else {
	await runSession(message);
}

async function runSession(message) {
	const log = join(values["session-dir"], `${values["session-id"]}.jsonl`);
	await appendFile(log, `${JSON.stringify(message)}\n`);
	if (message === "@follow-java-call") {
		const call = registerTools();
		const search = await call("personal_java_search", { query: "start()" });
		const evidence = search.content[0].text;
		const [path, line] = evidence.split(":");
		const read = await call("personal_java_read", { path, startLine: Number(line), endLine: Number(line) });
		const denied = await call("personal_java_read", { path: "jump/Private.java", startLine: 1, endLine: 1 });
		process.send({ kind: "model_usage", tokens: 85, costUsd: 0.001, billed: false });
		console.log(evidence, read.content[0].text, denied.isError, denied.content[0].text);
		if (process.connected) process.disconnect();
	} else if (message.startsWith("@read-memory ")) {
		const [, memoryId, rawVersion] = message.split(" ");
		if (!(values["append-system-prompt"] ?? "").includes(memoryId)) throw new Error("Memory ID is missing from the topic index.");
		const read = await registerTools()(MEMORY_READ, { memoryId, version: Number(rawVersion) });
		console.log(read.content[0].text);
		if (process.connected) process.disconnect();
	} else if (message === "记忆 @search-memory") {
		const call = registerTools();
		const found = await call(MEMORY_SEARCH, { query: "青铜天鹅" });
		if (found.isError) throw new Error(found.content[0].text);
		const index = JSON.parse(found.content[0].text.split("\n").at(-1));
		const entry = index[0];
		const read = await call(MEMORY_READ, { memoryId: entry.id, version: entry.version });
		console.log(read.content[0].text);
		if (process.connected) process.disconnect();
	} else {
		const history = (await readFile(log, "utf8")).trimEnd().split("\n").map(JSON.parse);
		console.log(history.join(" → "));
		if (values["append-system-prompt"]) console.log(values["append-system-prompt"]);
	}
}

function registerTools() {
	const registered = new Map();
	if (values.extension !== fileURLToPath(new URL("../src/pi-tools.mjs", import.meta.url))) {
		throw new Error("Expected the gateway tool extension.");
	}
	install({ registerTool: (tool) => registered.set(tool.name, tool), on: () => {} });
	return (name, args) => {
		if (!values.tools.split(",").includes(name)) throw new Error(`Tool not offered: ${name}`);
		return registered.get(name).execute(name, args);
	};
}
