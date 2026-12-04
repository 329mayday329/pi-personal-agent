// Persists complete daily intelligence reports and their settings.

import { DatabaseSync } from "node:sqlite";
import type { DailyIntelligenceReport } from "./daily-intelligence.ts";

export class DailyIntelligenceStore {
	readonly #db: DatabaseSync;

	constructor(databasePath: string) {
		this.#db = new DatabaseSync(databasePath);
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS daily_intelligence_reports (
				date TEXT PRIMARY KEY, report TEXT NOT NULL, generated_at INTEGER NOT NULL
			);
			CREATE TABLE IF NOT EXISTS daily_intelligence_settings (
				name TEXT PRIMARY KEY, value INTEGER NOT NULL
			);
		`);
	}

	save(report: DailyIntelligenceReport): void {
		this.#db.prepare(`
			INSERT INTO daily_intelligence_reports (date, report, generated_at) VALUES (?, ?, ?)
			ON CONFLICT(date) DO UPDATE SET report = excluded.report, generated_at = excluded.generated_at
		`).run(report.date, JSON.stringify(report), report.generatedAt);
	}

	get(date: string): DailyIntelligenceReport | undefined {
		const row = this.#db.prepare("SELECT report FROM daily_intelligence_reports WHERE date = ?")
			.get(date) as { report: string } | undefined;
		return row === undefined ? undefined : JSON.parse(row.report) as DailyIntelligenceReport;
	}

	recent(limit: number): DailyIntelligenceReport[] {
		return this.#db.prepare(`
			SELECT report FROM daily_intelligence_reports ORDER BY date DESC LIMIT ?
		`).all(limit).map((row) => JSON.parse((row as { report: string }).report) as DailyIntelligenceReport);
	}

	remindedBvids(since: number): Set<string> {
		const reports = this.#db.prepare(`
			SELECT report FROM daily_intelligence_reports WHERE generated_at >= ? ORDER BY generated_at DESC
		`).all(since) as { report: string }[];
		const bvids = new Set<string>();
		for (const row of reports) {
			const report = JSON.parse(row.report) as DailyIntelligenceReport;
			if (report.bilibili.kind !== "ready") continue;
			for (const video of report.bilibili.items) {
				if (video.recommendation !== "below_threshold") bvids.add(video.bvid);
			}
		}
		return bvids;
	}

	threshold(): number {
		const row = this.#db.prepare("SELECT value FROM daily_intelligence_settings WHERE name = 'video_threshold'")
			.get() as { value: number } | undefined;
		return row?.value ?? 80;
	}

	setThreshold(value: number): void {
		if (!Number.isSafeInteger(value) || value < 0 || value > 100) throw new RangeError("Video threshold must be an integer between 0 and 100.");
		this.#db.prepare(`
			INSERT INTO daily_intelligence_settings (name, value) VALUES ('video_threshold', ?)
			ON CONFLICT(name) DO UPDATE SET value = excluded.value
		`).run(value);
	}

	close(): void {
		this.#db.close();
	}
}
