// Resolves the tool allowance and concurrency for a single run.

import { DEFAULT_MEMORY_TOKEN_BUDGET, type HarnessProfileConfig } from "./harness-profile.ts";
import type { TurnTools } from "./runtime-tools.ts";

export type AppliedPolicy = {
	memoryLimit: number;
	memoryTokenBudget: number;
	planningMode: NonNullable<NonNullable<HarnessProfileConfig["planning"]>["mode"]>;
	maxTasks: number;
	maxReplans: number;
	tools: string[];
	maxToolCalls: number | null;
	maxParallel: number;
	peakToolConcurrency: number;
	interaction: NonNullable<HarnessProfileConfig["interaction"]>;
};

export function resolvePolicy(config: HarnessProfileConfig, tools: TurnTools | undefined): AppliedPolicy {
	const allow = config.toolRouting?.allowedTools;
	const preferred = config.toolRouting?.preferredTools ?? [];
	const names = (tools?.names ?? []).filter((name) => allow === undefined || allow.includes(name));
	const ordered = [...preferred.filter((name) => names.includes(name)), ...names.filter((name) => !preferred.includes(name))];
	return {
		memoryLimit: config.context?.memoryLimit ?? 6,
		memoryTokenBudget: config.context?.memoryTokenBudget ?? DEFAULT_MEMORY_TOKEN_BUDGET,
		planningMode: config.planning?.mode ?? "direct",
		maxTasks: config.planning?.maxTasks ?? 8,
		maxReplans: config.planning?.maxReplans ?? 2,
		tools: config.toolRouting?.maxCalls === 0 ? [] : ordered,
		maxToolCalls: config.toolRouting?.maxCalls ?? null,
		maxParallel: config.workflow?.execution === "parallel" ? config.workflow.maxParallel ?? 2 : 1,
		peakToolConcurrency: 0,
		interaction: config.interaction ?? {},
	};
}

export class ConcurrentWork {
	readonly #limit: number;
	readonly #waiting: (() => void)[] = [];
	#active = 0;
	peak = 0;

	constructor(limit: number) {
		this.#limit = limit;
	}

	async run<T>(work: () => Promise<T>): Promise<T> {
		if (this.#active === this.#limit) {
			const slot = Promise.withResolvers<void>();
			this.#waiting.push(slot.resolve);
			await slot.promise;
		} else {
			this.#active++;
			this.peak = Math.max(this.peak, this.#active);
		}
		try {
			return await work();
		} finally {
			const next = this.#waiting.shift();
			if (next === undefined) this.#active--;
			else next();
		}
	}
}
