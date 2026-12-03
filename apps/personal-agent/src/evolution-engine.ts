// Proposes, evaluates, and versions learned Java research profiles.

import { DatabaseSync } from "node:sqlite";
import { type Evaluation, evaluatePreferences, RESEARCH_KEYS } from "./evaluator.ts";
import type { JavaResearchPreferences } from "./memory-engine.ts";
import type { ResearchFeedback, TrajectoryStore } from "./trajectory-store.ts";

const TRAINING_RUNS = 20;
const HELD_OUT_RUNS = 10;
const BASELINE: JavaResearchPreferences = {
	architectureFirst: false,
	traceCalls: false,
	conciseCode: false,
	interviewSummary: false,
};

type Proposal = {
	baseVersion: number | null;
	profile: JavaResearchPreferences;
	trainingIds: string[];
	heldOutIds: string[];
	evaluation: Evaluation;
};

export type ProfileVersion = Proposal & { version: number; createdAt: number };

export type EvolutionResult =
	| { kind: "insufficient_feedback"; available: number }
	| { kind: "unchanged" }
	| { kind: "published" | "rejected"; candidate: ProfileVersion };

export class EvolutionEngine {
	readonly #db: DatabaseSync;
	readonly #trajectories: TrajectoryStore;

	constructor(databasePath: string, trajectories: TrajectoryStore) {
		this.#trajectories = trajectories;
		this.#db = new DatabaseSync(databasePath);
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS profiles (
				version INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, proposal TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS profile_selection (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER);
			INSERT INTO profile_selection (id, version) VALUES (1, NULL) ON CONFLICT(id) DO NOTHING;
		`);
	}

	active(): ProfileVersion | null {
		const row = this.#db.prepare(`
			SELECT profiles.* FROM profiles JOIN profile_selection ON profile_selection.version = profiles.version
			WHERE profile_selection.id = 1
		`).get() as ProfileRow | undefined;
		return row === undefined ? null : profileOf(row);
	}

	history(): ProfileVersion[] {
		return (this.#db.prepare("SELECT * FROM profiles ORDER BY version DESC LIMIT 20").all() as ProfileRow[])
			.map(profileOf);
	}

	evolve(now: number): EvolutionResult {
		const sample = this.#trajectories.researchLabels(TRAINING_RUNS + HELD_OUT_RUNS);
		if (sample.length < TRAINING_RUNS + HELD_OUT_RUNS) {
			return { kind: "insufficient_feedback", available: sample.length };
		}
		const heldOut = sample.slice(0, HELD_OUT_RUNS);
		const training = sample.slice(HELD_OUT_RUNS);
		const active = this.active();
		const baseline = active?.profile ?? BASELINE;
		const profile = learn(baseline, training.map((trace) => trace.feedback));
		if (RESEARCH_KEYS.every((key) => profile[key] === baseline[key])) return { kind: "unchanged" };
		const proposal: Proposal = {
			baseVersion: active?.version ?? null,
			profile,
			trainingIds: training.map((trace) => trace.id),
			heldOutIds: heldOut.map((trace) => trace.id),
			evaluation: evaluatePreferences(baseline, profile, heldOut.map((trace) => trace.feedback)),
		};
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const result = this.#db.prepare("INSERT INTO profiles (created_at, proposal) VALUES (?, ?)")
				.run(now, JSON.stringify(proposal));
			const version = Number(result.lastInsertRowid);
			if (proposal.evaluation.passed) this.#select(version);
			this.#db.exec("COMMIT");
			return {
				kind: proposal.evaluation.passed ? "published" : "rejected",
				candidate: { ...proposal, version, createdAt: now },
			};
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	activate(version: number | null): boolean {
		if (version !== null) {
			const row = this.#db.prepare("SELECT * FROM profiles WHERE version = ?").get(version) as ProfileRow | undefined;
			if (row === undefined || !profileOf(row).evaluation.passed) return false;
		}
		this.#select(version);
		return true;
	}

	close(): void {
		this.#db.close();
	}

	#select(version: number | null): void {
		this.#db.prepare("UPDATE profile_selection SET version = ? WHERE id = 1").run(version);
	}
}

type ProfileRow = { version: number; created_at: number; proposal: string };

function profileOf(row: ProfileRow): ProfileVersion {
	// Only evolve() writes this serialized proposal.
	return { ...(JSON.parse(row.proposal) as Proposal), version: row.version, createdAt: row.created_at };
}

function learn(baseline: JavaResearchPreferences, training: readonly ResearchFeedback[]): JavaResearchPreferences {
	const profile = { ...baseline };
	for (const key of RESEARCH_KEYS) {
		const labels = training.flatMap((feedback) => (feedback[key] === undefined ? [] : [feedback[key]]));
		if (labels.length < 5) continue;
		const support = labels.filter((label) => label).length / labels.length;
		if (support >= 0.75) profile[key] = true;
		else if (support <= 0.25) profile[key] = false;
	}
	return profile;
}
