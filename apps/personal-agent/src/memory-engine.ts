// Stores explicit Java research preferences for the local gateway owner.

import { DatabaseSync } from "node:sqlite";
import type { JavaResearchPreferences } from "./harness-profile.ts";
import { LongTermMemory } from "./long-term-memory.ts";
import { MemoryCandidateStore } from "./memory-candidate-store.ts";
import { MemoryExtractionJobStore } from "./memory-extraction-job-store.ts";
import { MemoryRawStore } from "./memory-raw-store.ts";

export type { JavaResearchPreferences } from "./harness-profile.ts";

export class MemoryEngine {
	readonly #db: DatabaseSync;
	readonly longTerm: LongTermMemory;
	readonly candidates: MemoryCandidateStore;
	readonly extractionJobs: MemoryExtractionJobStore;
	readonly rawMemories: MemoryRawStore;

	constructor(databasePath: string) {
		this.#db = new DatabaseSync(databasePath);
		this.longTerm = new LongTermMemory(this.#db);
		this.candidates = new MemoryCandidateStore(this.#db, this.longTerm);
		this.extractionJobs = new MemoryExtractionJobStore(this.#db);
		this.rawMemories = new MemoryRawStore(this.#db);
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS java_research_preferences (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				architecture_first INTEGER NOT NULL,
				trace_calls INTEGER NOT NULL,
				concise_code INTEGER NOT NULL,
				interview_summary INTEGER NOT NULL
			)
		`);
	}

	getJavaResearch(): JavaResearchPreferences | null {
		const row = this.#db.prepare("SELECT * FROM java_research_preferences WHERE id = 1").get();
		if (row === undefined) return null;
		return {
			architectureFirst: row.architecture_first === 1,
			traceCalls: row.trace_calls === 1,
			conciseCode: row.concise_code === 1,
			interviewSummary: row.interview_summary === 1,
		};
	}

	setJavaResearch(preferences: JavaResearchPreferences): void {
		this.#db.prepare(`
			INSERT INTO java_research_preferences (id, architecture_first, trace_calls, concise_code, interview_summary)
			VALUES (1, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				architecture_first = excluded.architecture_first,
				trace_calls = excluded.trace_calls,
				concise_code = excluded.concise_code,
				interview_summary = excluded.interview_summary
		`).run(
			Number(preferences.architectureFirst),
			Number(preferences.traceCalls),
			Number(preferences.conciseCode),
			Number(preferences.interviewSummary),
		);
	}

	clearJavaResearch(): void {
		this.#db.prepare("DELETE FROM java_research_preferences WHERE id = 1").run();
	}

	close(): void {
		this.#db.close();
	}
}
