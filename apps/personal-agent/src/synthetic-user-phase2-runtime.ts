// Provides deterministic, instrumented runtimes for the synthetic-user integration benchmark.

import type { AgentRuntime } from "./session-manager.ts";
import type { MemoryCapture } from "./memory-capture.ts";
import type { ModelUsage } from "./runtime-tools.ts";

export type FakeRuntimeTelemetry = {
	extractionInvocations: number;
	agentInvocations: number;
	providerCallCount: number;
	modelUsageEventCount: number;
};

export type RecordedAgentCall = {
	sessionId: string;
	message: string;
	systemContext: string | undefined;
	toolNames: readonly string[] | undefined;
};

/** Creates a MemoryCapture Runtime that returns only its supplied deterministic fixture. */
export function deterministicExtractionRuntime(output: string, telemetry: FakeRuntimeTelemetry): ConstructorParameters<typeof MemoryCapture>[3] {
	return async () => {
		telemetry.extractionInvocations++;
		return output;
	};
}

/** Records actual Workflow inputs and returns a fixture response without contacting a provider. */
export class DeterministicAgentRuntime {
	readonly telemetry: FakeRuntimeTelemetry;
	readonly calls: RecordedAgentCall[] = [];
	readonly #replies = new Map<string, string>();
	readonly run: AgentRuntime;

	constructor(telemetry: FakeRuntimeTelemetry) {
		this.telemetry = telemetry;
		this.run = async (sessionId, message, systemContext, tools, _onUsage: ((usage: ModelUsage) => void) | undefined) => {
			this.telemetry.agentInvocations++;
			this.calls.push({ sessionId, message, systemContext, toolNames: tools?.names });
			const reply = this.#replies.get(sessionId);
			if (reply === undefined) throw new Error("synthetic_runtime_reply_not_configured");
			return reply;
		};
	}

	setReply(sessionId: string, reply: string): void {
		this.#replies.set(sessionId, reply);
	}
}

/** Creates zeroed telemetry for one benchmark execution. */
export function fakeRuntimeTelemetry(): FakeRuntimeTelemetry {
	return { extractionInvocations: 0, agentInvocations: 0, providerCallCount: 0, modelUsageEventCount: 0 };
}
