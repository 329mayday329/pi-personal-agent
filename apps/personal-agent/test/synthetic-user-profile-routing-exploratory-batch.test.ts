// Verifies all 12 exploratory Profile Routing R0/R1 pairs with a local Fake Runtime.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { loadProfileRoutingAddendum, type SyntheticUserPhase23ModelCall } from "../src/synthetic-user-phase23-runner.ts";
import {
	runProfileRoutingPair, type ProfileRoutingExploratoryPair,
} from "../src/synthetic-user-profile-routing-exploratory-batch-runner.ts";

const modelMetadata = {
	provider: "fake-runtime",
	model: "fake-runtime",
	api: "fake",
	endpointHost: "localhost",
	piRuntimeVersion: "not-used",
	contextWindow: 128000,
	reasoning: false,
	temperature: "not-configured",
	seed: "not-configured",
	maxOutputTokens: "not-configured",
};

test("completes all 12 Draft Profile Routing pairs without model or tool access", async () => {
	const loaded = await loadProfileRoutingAddendum();
	const calls: SyntheticUserPhase23ModelCall[] = [];
	let fakeCallCount = 0;
	const callModel = async (
		stage: SyntheticUserPhase23ModelCall["stage"],
		scenarioId: string,
		traceId: string | undefined,
		message: string,
		systemContext: string,
	): Promise<string> => {
		fakeCallCount++;
		const rawOutput = "已按当前上下文处理。";
		calls.push({
			stage,
			scenarioId,
			...(traceId === undefined ? {} : { traceId }),
			message,
			systemContext,
			systemContextSha256: createHash("sha256").update(systemContext, "utf8").digest("hex"),
			startedAt: new Date().toISOString(),
			elapsedMs: 0,
			usage: [],
			rawOutput,
			status: "completed",
			toolTelemetry: {
				registeredExtensionNames: [],
				registeredToolDefinitions: [],
				registeredToolDefinitionCount: 0,
				modelVisibleToolNames: [],
				modelVisibleToolCount: 0,
				toolExecutionCount: 0,
				structuredToolCallCount: 0,
				invalidStructuredCallCount: 0,
				successfulToolExecutionCount: 0,
			},
		});
		return rawOutput;
	};

	const pairs: ProfileRoutingExploratoryPair[] = [];
	for (const scenario of loaded.addendum.scenarios) {
		pairs.push(await runProfileRoutingPair(scenario, "fake-run", modelMetadata, callModel, calls));
	}

	assert.equal(fakeCallCount, 24);
	assert.equal(pairs.length, 12);
	assert.ok(pairs.every(({ allGatesPassed, status }) => allGatesPassed && status === "completed"));
	assert.ok(pairs.every(({ workflows }) => workflows.length === 2));
	assert.ok(pairs.every(({ workflows }) => workflows.every(({ toolProtocol }) =>
		toolProtocol.modelCallCount === 1 && toolProtocol.pureNoToolModeProven &&
		toolProtocol.toolExecutionCount === 0 && toolProtocol.toolHallucinationReplyCount === 0)));
});
