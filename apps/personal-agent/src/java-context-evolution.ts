// Proposes a context ranking change from reviewed runs and gates it on unseen repo tasks.

import type { EvolutionEngine } from "./evolution-engine.ts";
import { javaResearchFromConfig } from "./harness-profile.ts";
import { type ExperimentInput, runContextExperiment } from "./java-context-experiment.ts";
import { taskFingerprint } from "./run-trace.ts";
import type { MemoryEngine } from "./memory-engine.ts";
import type { EvaluationRuntime } from "./pi-runtime.ts";
import type { ToolRouter } from "./tool-router.ts";
import type { Trajectory, TrajectoryStore } from "./trajectory-store.ts";

export class JavaContextEvolution {
	readonly #evolution: EvolutionEngine;
	readonly #trajectories: TrajectoryStore;
	readonly #memory: MemoryEngine;
	readonly #repository: (projectId: string) => ToolRouter | undefined;
	readonly #run: EvaluationRuntime;
	readonly #running = new Set<string>();

	constructor(
		evolution: EvolutionEngine, trajectories: TrajectoryStore, memory: MemoryEngine,
		repository: (projectId: string) => ToolRouter | undefined, run: EvaluationRuntime,
	) {
		this.#evolution = evolution;
		this.#trajectories = trajectories;
		this.#memory = memory;
		this.#repository = repository;
		this.#run = run;
	}

	async propose(input: ExperimentInput) {
		const { projectId } = input;
		const repository = this.#repository(projectId);
		if (repository === undefined) return { kind: "source_unavailable" } as const;
		if (this.#running.has(projectId)) return { kind: "busy" } as const;
		const baseVersion = this.#evolution.active({ kind: "project", projectId })?.profile.version ?? null;
		const snapshot = this.#evolution.resolve("java-research", this.#memory.getJavaResearch(), projectId, Date.now());
		const ranking = snapshot.config.context?.memoryRanking;
		if (ranking === "source-first") return { kind: "unchanged" } as const;
		const reviewed = new Map<string, Trajectory>();
		for (const trace of this.#trajectories.reviewedRuns("java-research", 100)) {
			if (trace.profileSnapshot?.projectId === projectId && trace.outcome === "completed" &&
				trace.taskFingerprint !== undefined && !reviewed.has(trace.taskFingerprint)) reviewed.set(trace.taskFingerprint, trace);
		}
		if (input.tasks.some(({ message }) => reviewed.has(taskFingerprint(message)))) return { kind: "task_overlap" } as const;
		const training = [...reviewed.values()].slice(0, 30);
		const missing = training.filter((trace) => trace.review?.missingEvidence).length;
		if (training.length < 3 || missing < 2 || missing * 2 < training.length) {
			return { kind: "insufficient_evidence", reviewed: training.length, missingEvidence: missing } as const;
		}
		this.#running.add(projectId);
		try {
			const outcome = await runContextExperiment(input, repository, this.#memory.longTerm, this.#run,
				javaResearchFromConfig(snapshot.config), ranking, "source-first",
				{ limit: snapshot.config.context?.memoryLimit, maxTokens: snapshot.config.context?.memoryTokenBudget });
			if (outcome.kind !== "evaluated") return outcome;
			const candidate = this.#evolution.proposeJavaContext(projectId, baseVersion, training.map(({ id }) => id),
				outcome.experiment, outcome.passed, Date.now());
			return candidate === undefined ? { kind: "base_changed" } as const :
				{ kind: outcome.passed ? "proposed" : "rejected", candidate } as const;
		} finally {
			this.#running.delete(projectId);
		}
	}
}
