// Provides the isolated profile-route-009 R0/R1 command with a default Fake Runtime dry run.

import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import {
	decideProfileRerunAuthorization, executeProfileRerun, loadProfileRerunPreflight,
	PROFILE_RERUN_AUTHORIZATION_ENV, PROFILE_RERUN_AUTHORIZATION_PHRASE, PROFILE_RERUN_SCENARIO_ID,
	PROFILE_RERUN_EXPECTED_PI_ENTRY, runProfileRerunDryRun,
	type ProfileRerunAuthorizationDecision, type ProfileRerunExecutionResult, type ProfileRerunPreflight,
	type ProfileRerunDryRunResult,
} from "./synthetic-user-profile-rerun-runner.ts";

export type ProfileRerunCliResult = ProfileRerunDryRunResult | ProfileRerunExecutionResult;
export type ProfileRerunCliDependencies = {
	loadPreflight: (piEntry: string) => Promise<ProfileRerunPreflight>;
	runDryRun: (preflight: ProfileRerunPreflight) => Promise<ProfileRerunDryRunResult>;
	execute: (preflight: ProfileRerunPreflight, authorization: Extract<ProfileRerunAuthorizationDecision, { kind: "authorized" }>["authorization"])
		=> Promise<ProfileRerunExecutionResult>;
};

const DEFAULT_DEPENDENCIES: ProfileRerunCliDependencies = {
	loadPreflight: loadProfileRerunPreflight,
	runDryRun: runProfileRerunDryRun,
	execute: executeProfileRerun,
};

/** Runs the isolated command and requires conversation plus operator confirmation for real requests. */
export async function runProfileRerunCli(
	args: readonly string[],
	environment: NodeJS.ProcessEnv,
	confirmOperator: () => Promise<string>,
	dependencies: ProfileRerunCliDependencies = DEFAULT_DEPENDENCIES,
): Promise<ProfileRerunCliResult> {
	const { values, positionals } = parseArgs({
		args: [...args],
		options: {
			scenario: { type: "string", default: PROFILE_RERUN_SCENARIO_ID },
			"pi-entry": { type: "string", default: PROFILE_RERUN_EXPECTED_PI_ENTRY },
			"dry-run": { type: "boolean" },
			execute: { type: "boolean" },
		},
		strict: true,
		allowPositionals: false,
	});
	if (positionals.length !== 0 || values.scenario !== PROFILE_RERUN_SCENARIO_ID) {
		throw new Error("profile_rerun_requires_exact_profile_route_009_scenario");
	}
	if (values.execute === true && values["dry-run"] === true) {
		throw new Error("profile_rerun_dry_run_and_execute_are_mutually_exclusive");
	}
	if (values.execute !== true) {
		const preflight = await dependencies.loadPreflight(values["pi-entry"]!);
		return dependencies.runDryRun(preflight);
	}
	const conversationApproval = environment[PROFILE_RERUN_AUTHORIZATION_ENV];
	if (conversationApproval !== PROFILE_RERUN_AUTHORIZATION_PHRASE) {
		throw new Error("profile_rerun_conversation_approval_required");
	}
	const operatorConfirmation = await confirmOperator();
	const authorization = decideProfileRerunAuthorization(true, conversationApproval, operatorConfirmation);
	if (authorization.kind === "denied") throw new Error(`profile_rerun_authorization_denied:${authorization.reason}`);
	if (authorization.kind === "dry_run") throw new Error("profile_rerun_execute_mode_required");
	const preflight = await dependencies.loadPreflight(values["pi-entry"]!);
	const dryRun = await dependencies.runDryRun(preflight);
	if (!dryRun.readyForExecution) throw new Error("profile_rerun_dry_run_gate_failed");
	return dependencies.execute(preflight, authorization.authorization);
}

async function confirmOperator(): Promise<string> {
	const terminal = createInterface({ input: stdin, output: stdout });
	try {
		return await terminal.question(`Type exactly ${PROFILE_RERUN_AUTHORIZATION_PHRASE} to confirm: `);
	} finally {
		terminal.close();
	}
}

async function main(): Promise<void> {
	const result = await runProfileRerunCli(process.argv.slice(2), process.env, confirmOperator);
	stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	main().catch((error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`${message}\n`);
		process.exitCode = 1;
	});
}
