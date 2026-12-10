// Stores owner-confirmed memory and retrieves it for the current task scope.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TaskKind } from "./context-engine.ts";
import { DEFAULT_MEMORY_TOKEN_BUDGET, OWNER_PROFILE_ID, type MemoryRanking } from "./harness-profile.ts";
import { ExpiringLruCache } from "./memory-cache.ts";
import { createMemorySummary, type MemorySummary, type MemorySummaryScope } from "./memory-summary.ts";

export type MemoryKind = "profile" | "semantic" | "episodic" | "procedural";
export type MemorySourceType = "user" | "source" | "answer" | "trajectory";
export type MemoryDraft = {
	kind: MemoryKind;
	projectId: string | null;
	taskKind: TaskKind | null;
	title: string;
	content: string;
	source: string;
	sourceType: MemorySourceType;
	sourceRef: string | null;
	sourceQuote: string;
	sourceRevision: string | null;
	expiresAt?: number | null;
};
export type MemoryEntry = MemoryDraft & { expiresAt: number | null; id: string; version: number; updatedAt: number };
export type MemoryRevision = MemoryDraft & { expiresAt: number | null; memoryId: string; version: number; reason: string; changedAt: number };
export type MemoryReference = Pick<MemoryEntry, "id" | "version">;
export type MemorySelection = { entry: MemoryEntry; reasons: string[] };
export type MemoryRetrievalMetrics = {
	cacheHit: boolean;
	elapsedMs: number;
	candidateQueryMs: number;
	fullTextQueryMs: number;
	rankingMs: number;
	candidateCount: number;
	fullTextCandidateCount: number;
	selectedCount: number;
	selectedTokenEstimate: number;
};
export type MemoryRetrievalOptions = {
	ranking?: MemoryRanking;
	limit?: number;
	maxTokens?: number;
	candidateLimit?: number;
	memoryScope?: "task" | "project" | "all";
	memoryKind?: MemoryKind;
	mmrLambda?: number;
	profileVersion?: string;
	onMetrics?: (metrics: MemoryRetrievalMetrics) => void;
};
type RankedMemoryCandidate = {
	entry: MemoryEntry;
	score: number;
	fullTextRank: number | undefined;
	matches: boolean;
	eligible: boolean;
	reasons: string[];
	features: Set<string>;
	estimatedTokens: number;
};
type CachedMemorySelection = { id: string; version: number; reasons: string[] };
type CachedMemoryRetrieval = {
	selections: CachedMemorySelection[];
	candidateCount: number;
	fullTextCandidateCount: number;
};
type ResolvedMemoryRetrieval = {
	selections: MemorySelection[];
	candidateCount: number;
	fullTextCandidateCount: number;
};
type MemoryScopeBucket = { where: string; parameters: (string | null)[] };

const SELECT = "id, version, kind, project_id AS projectId, task_kind AS taskKind, title, content, source, source_type AS sourceType, source_ref AS sourceRef, source_quote AS sourceQuote, source_revision AS sourceRevision, expires_at AS expiresAt, updated_at AS updatedAt";
const SEARCH_SELECT = "m.id, m.version, m.kind, m.project_id AS projectId, m.task_kind AS taskKind, m.title, m.content, m.source, m.source_type AS sourceType, m.source_ref AS sourceRef, m.source_quote AS sourceQuote, m.source_revision AS sourceRevision, m.expires_at AS expiresAt, m.updated_at AS updatedAt";
const REVISION_SELECT = "memory_id AS memoryId, version, kind, project_id AS projectId, task_kind AS taskKind, title, content, source, source_type AS sourceType, source_ref AS sourceRef, source_quote AS sourceQuote, source_revision AS sourceRevision, expires_at AS expiresAt, reason, changed_at AS changedAt";
const MAX_RETRIEVAL_CANDIDATES = 60;
const MAX_SELECTED_MEMORIES = 6;
const RETRIEVAL_CACHE_CAPACITY = 256;
const RETRIEVAL_CACHE_TTL_MS = 60_000;
const RETRIEVAL_POLICY_VERSION = 1;
const MMR_RELEVANCE_WEIGHT = 0.5;
const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export class LongTermMemory {
	readonly #db: DatabaseSync;
	readonly #retrievalCache = new ExpiringLruCache<CachedMemoryRetrieval>(
		RETRIEVAL_CACHE_CAPACITY, RETRIEVAL_CACHE_TTL_MS,
	);

	constructor(db: DatabaseSync) {
		this.#db = db;
		db.exec(`
			CREATE TABLE IF NOT EXISTS memories (
				id TEXT PRIMARY KEY, version INTEGER NOT NULL, kind TEXT NOT NULL, project_id TEXT,
				task_kind TEXT, title TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL,
				source_type TEXT NOT NULL DEFAULT 'user', source_ref TEXT, source_quote TEXT NOT NULL DEFAULT '',
				source_revision TEXT, expires_at INTEGER, updated_at INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS memory_scope ON memories(project_id, task_kind, updated_at);
			CREATE TABLE IF NOT EXISTS memory_revisions (
				memory_id TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL, project_id TEXT,
				task_kind TEXT, title TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL,
				source_type TEXT NOT NULL DEFAULT 'user', source_ref TEXT, source_quote TEXT NOT NULL DEFAULT '', source_revision TEXT,
				expires_at INTEGER,
				reason TEXT NOT NULL, changed_at INTEGER NOT NULL, PRIMARY KEY(memory_id, version)
			);
			CREATE TABLE IF NOT EXISTS memory_revision_migrations (id INTEGER PRIMARY KEY);
			CREATE TABLE IF NOT EXISTS memory_layer_migrations (id INTEGER PRIMARY KEY);
			CREATE TABLE IF NOT EXISTS memory_provenance_migrations (id INTEGER PRIMARY KEY);
		`);
		db.exec("CREATE TABLE IF NOT EXISTS memory_summaries (scope_key TEXT PRIMARY KEY, memory_index_version INTEGER NOT NULL, summary_json TEXT NOT NULL, generated_at INTEGER NOT NULL)");
		this.#migrateProvenanceColumns();
		this.#migrateExpiryColumns();
		this.#migrateRevisionBaseline();
		this.#migrateMemoryLayers();
		this.#migrateMemoryProvenance();
		this.#createMemorySearchIndex();
		this.#migrateMemorySearchIndex();
	}

	#migrateProvenanceColumns(): void {
		for (const table of ["memories", "memory_revisions"] as const) {
			const columns = this.#db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
			const names = new Set(columns.map(({ name }) => name));
			if (!names.has("source_type")) this.#db.exec(`ALTER TABLE ${table} ADD COLUMN source_type TEXT NOT NULL DEFAULT 'user'`);
			if (!names.has("source_ref")) this.#db.exec(`ALTER TABLE ${table} ADD COLUMN source_ref TEXT`);
			if (!names.has("source_quote")) this.#db.exec(`ALTER TABLE ${table} ADD COLUMN source_quote TEXT NOT NULL DEFAULT ''`);
			if (!names.has("source_revision")) this.#db.exec(`ALTER TABLE ${table} ADD COLUMN source_revision TEXT`);
		}
	}

	#migrateExpiryColumns(): void {
		for (const table of ["memories", "memory_revisions"] as const) {
			const columns = this.#db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
			if (!columns.some(({ name }) => name === "expires_at")) {
				this.#db.exec(`ALTER TABLE ${table} ADD COLUMN expires_at INTEGER`);
			}
		}
	}

	#migrateRevisionBaseline(): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const migration = this.#db.prepare("SELECT id FROM memory_revision_migrations WHERE id = 1").get();
			if (migration === undefined) {
				this.#db.prepare(`
					INSERT OR IGNORE INTO memory_revisions (
						memory_id, version, kind, project_id, task_kind, title, content, source,
						source_type, source_ref, source_quote, source_revision, expires_at, reason, changed_at
					)
					SELECT id, version, kind, project_id, task_kind, title, content, source,
						source_type, source_ref, source_quote, source_revision, expires_at, '迁移前版本基线', updated_at FROM memories
				`).run();
				this.#db.prepare("INSERT INTO memory_revision_migrations (id) VALUES (1)").run();
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	#migrateMemoryLayers(): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const migration = this.#db.prepare("SELECT id FROM memory_layer_migrations WHERE id = 1").get();
			if (migration === undefined) {
				for (const table of ["memories", "memory_revisions"] as const) {
					this.#db.exec(`
						UPDATE ${table} SET kind = CASE kind
							WHEN 'preference' THEN 'profile'
							WHEN 'project_fact' THEN 'semantic'
							WHEN 'task_progress' THEN 'episodic'
							WHEN 'delivered_result' THEN 'episodic'
							ELSE kind
						END
						WHERE kind IN ('preference', 'project_fact', 'task_progress', 'delivered_result')
					`);
				}
				this.#db.prepare("INSERT INTO memory_layer_migrations (id) VALUES (1)").run();
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	#migrateMemoryProvenance(): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const migration = this.#db.prepare("SELECT id FROM memory_provenance_migrations WHERE id = 1").get();
			if (migration === undefined) {
				for (const table of ["memories", "memory_revisions"] as const) {
					this.#db.exec(`
						UPDATE ${table}
						SET source_type = CASE kind
							WHEN 'profile' THEN 'user'
							WHEN 'semantic' THEN 'source'
							WHEN 'episodic' THEN 'answer'
							ELSE source_type
						END,
						source_ref = CASE WHEN source = '' THEN NULL ELSE source END
					`);
				}
				this.#db.prepare("INSERT INTO memory_provenance_migrations (id) VALUES (1)").run();
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	#migrateMemorySearchIndex(): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const migration = this.#db.prepare("SELECT id FROM memory_search_migrations WHERE id = 1").get();
			if (migration === undefined) {
				this.#db.prepare("INSERT INTO memory_search(memory_search) VALUES ('rebuild')").run();
				this.#db.prepare("INSERT INTO memory_search_migrations (id) VALUES (1)").run();
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	#createMemorySearchIndex(): void {
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS memory_index_state (
				id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL
			);
			INSERT OR IGNORE INTO memory_index_state (id, version) VALUES (1, 0);
			CREATE VIRTUAL TABLE IF NOT EXISTS memory_search USING fts5(
				title, content, source_quote, content='memories', content_rowid='rowid', tokenize=trigram
			);
			CREATE TABLE IF NOT EXISTS memory_search_migrations (id INTEGER PRIMARY KEY);
			CREATE TRIGGER IF NOT EXISTS memory_search_insert AFTER INSERT ON memories BEGIN
				INSERT INTO memory_search (rowid, title, content, source_quote)
				VALUES (new.rowid, new.title, new.content, new.source_quote);
			END;
			CREATE TRIGGER IF NOT EXISTS memory_search_delete AFTER DELETE ON memories BEGIN
				INSERT INTO memory_search (memory_search, rowid, title, content, source_quote)
				VALUES ('delete', old.rowid, old.title, old.content, old.source_quote);
			END;
			CREATE TRIGGER IF NOT EXISTS memory_search_update AFTER UPDATE ON memories BEGIN
				INSERT INTO memory_search (memory_search, rowid, title, content, source_quote)
				VALUES ('delete', old.rowid, old.title, old.content, old.source_quote);
				INSERT INTO memory_search (rowid, title, content, source_quote)
				VALUES (new.rowid, new.title, new.content, new.source_quote);
			END;
			CREATE TRIGGER IF NOT EXISTS memory_index_insert AFTER INSERT ON memories BEGIN
				UPDATE memory_index_state SET version = version + 1 WHERE id = 1;
			END;
			CREATE TRIGGER IF NOT EXISTS memory_index_delete AFTER DELETE ON memories BEGIN
				UPDATE memory_index_state SET version = version + 1 WHERE id = 1;
			END;
			CREATE TRIGGER IF NOT EXISTS memory_index_update AFTER UPDATE ON memories BEGIN
				UPDATE memory_index_state SET version = version + 1 WHERE id = 1;
			END;
		`);
	}

	recent(): MemoryEntry[] {
		this.pruneExpired(Date.now());
		return this.#db.prepare(`SELECT ${SELECT} FROM memories ORDER BY updated_at DESC, rowid DESC LIMIT 100`)
			.all() as MemoryEntry[];
	}

	summary(scope: MemorySummaryScope, now: number): MemorySummary {
		this.pruneExpired(now);
		const scopeKey = memorySummaryScopeKey(scope);
		const memoryIndexVersion = this.indexVersion();
		const cached = this.#db.prepare(
			"SELECT summary_json AS summary FROM memory_summaries WHERE scope_key = ? AND memory_index_version = ?",
		).get(scopeKey, memoryIndexVersion) as { summary: string } | undefined;
		if (cached !== undefined) return JSON.parse(cached.summary) as MemorySummary;
		const where = "(project_id IS NULL OR project_id = ?) AND (task_kind IS NULL OR task_kind = ?)" +
			" AND (expires_at IS NULL OR expires_at > ?)";
		const totalRow = this.#db.prepare("SELECT COUNT(*) AS count FROM memories WHERE " + where)
			.get(scope.projectId, scope.taskKind, now) as { count: number | bigint };
		const memories = this.#db.prepare(
			"SELECT " + SELECT + " FROM memories WHERE " + where +
			" ORDER BY CASE kind WHEN 'profile' THEN 0 WHEN 'procedural' THEN 1 WHEN 'semantic' THEN 2 ELSE 3 END," +
			" updated_at DESC, rowid DESC LIMIT 500",
		).all(scope.projectId, scope.taskKind, now) as MemoryEntry[];
		const summary = createMemorySummary(scope, memoryIndexVersion, now, Number(totalRow.count), memories);
		this.#db.prepare([
			"INSERT INTO memory_summaries (scope_key, memory_index_version, summary_json, generated_at)",
			"VALUES (?, ?, ?, ?)",
			"ON CONFLICT(scope_key) DO UPDATE SET memory_index_version = excluded.memory_index_version,",
			"summary_json = excluded.summary_json, generated_at = excluded.generated_at",
		].join("\n")).run(scopeKey, memoryIndexVersion, JSON.stringify(summary), now);
		return summary;
	}

	/** Returns the persisted memory index version used to validate run context checkpoints. */
	indexVersion(): number {
		const row = this.#db.prepare("SELECT version FROM memory_index_state WHERE id = 1").get() as { version: number };
		return row.version;
	}

	/** Checks whether an unexpired memory exists in the requested retrieval scope. */
	hasMemories(
		taskKind: TaskKind, projectId: string | undefined, memoryScope: "task" | "project" | "all", memoryKind?: MemoryKind,
	): boolean {
		const filters = ["(expires_at IS NULL OR expires_at > ?)"];
		const parameters: (string | number | null)[] = [Date.now()];
		if (memoryScope !== "all") {
			filters.push("(project_id IS NULL OR project_id = ?)");
			parameters.push(projectId ?? null);
		}
		if (memoryScope === "task" && memoryKind !== "profile") {
			filters.push("(task_kind IS NULL OR task_kind = ?)");
			parameters.push(taskKind);
		}
		if (memoryKind !== undefined) {
			filters.push("kind = ?");
			parameters.push(memoryKind);
		}
		return this.#db.prepare(`SELECT 1 FROM memories WHERE ${filters.join(" AND ")} LIMIT 1`).get(...parameters) !== undefined;
	}

	/** Resolves exact current memory versions in checkpoint order, or returns undefined when any reference is stale. */
	resolveCurrent(references: readonly MemoryReference[]): MemoryEntry[] | undefined {
		if (references.length === 0) return [];
		const placeholders = references.map(() => "?").join(", ");
		const rows = this.#db.prepare(`SELECT ${SELECT} FROM memories WHERE id IN (${placeholders}) AND (expires_at IS NULL OR expires_at > ?)`)
			.all(...references.map(({ id }) => id), Date.now()) as MemoryEntry[];
		const entries = new Map(rows.map((entry) => [entry.id, entry]));
		const resolved: MemoryEntry[] = [];
		for (const reference of references) {
			const entry = entries.get(reference.id);
			if (entry === undefined || entry.version !== reference.version) return undefined;
			resolved.push(entry);
		}
		return resolved;
	}

	/** Reads one unexpired memory only when its indexed version is still current. */
	readVersion(id: string, version: number, now: number): MemoryEntry | undefined {
		return this.#db.prepare(`
			SELECT ${SELECT} FROM memories WHERE id = ? AND version = ? AND (expires_at IS NULL OR expires_at > ?)
		`).get(id, version, now) as MemoryEntry | undefined;
	}

	add(draft: MemoryDraft, now: number, reason: string): MemoryEntry {
		const id = randomUUID();
		const { kind, projectId, taskKind, title, content, source, sourceType, sourceRef, sourceQuote, sourceRevision } = draft;
		this.#db.exec("SAVEPOINT memory_add");
		try {
			this.#db.prepare(`
				INSERT INTO memories (
					id, version, kind, project_id, task_kind, title, content, source,
					source_type, source_ref, source_quote, source_revision, expires_at, updated_at
				) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`).run(id, kind, projectId, taskKind, title, content, source, sourceType, sourceRef, sourceQuote,
				sourceRevision, draft.expiresAt ?? null, now);
			this.#recordRevision(id, 1, draft, reason, now);
			this.#db.exec("RELEASE memory_add");
			this.#invalidateRetrievalCache();
			return { ...draft, expiresAt: draft.expiresAt ?? null, id, version: 1, updatedAt: now };
		} catch (error) {
			this.#db.exec("ROLLBACK TO memory_add");
			this.#db.exec("RELEASE memory_add");
			throw error;
		}
	}

	update(id: string, version: number, draft: MemoryDraft, now: number, reason: string): MemoryEntry | undefined {
		const { kind, projectId, taskKind, title, content, source, sourceType, sourceRef, sourceQuote, sourceRevision } = draft;
		this.#db.exec("SAVEPOINT memory_update");
		try {
			const entry = this.#db.prepare(`
				UPDATE memories SET version = version + 1, kind = ?, project_id = ?, task_kind = ?,
					title = ?, content = ?, source = ?, source_type = ?, source_ref = ?, source_quote = ?, source_revision = ?,
					expires_at = ?, updated_at = ?
				WHERE id = ? AND version = ? AND (expires_at IS NULL OR expires_at > ?) RETURNING ${SELECT}
			`).get(kind, projectId, taskKind, title, content, source, sourceType, sourceRef, sourceQuote, sourceRevision,
				draft.expiresAt ?? null, now, id, version, now) as MemoryEntry | undefined;
			if (entry !== undefined) this.#recordRevision(id, entry.version, draft, reason, now);
			this.#db.exec("RELEASE memory_update");
			if (entry !== undefined) this.#invalidateRetrievalCache();
			return entry;
		} catch (error) {
			this.#db.exec("ROLLBACK TO memory_update");
			this.#db.exec("RELEASE memory_update");
			throw error;
		}
	}

	revisions(id: string): MemoryRevision[] | undefined {
		const revisions = this.#db.prepare(`SELECT ${REVISION_SELECT} FROM memory_revisions WHERE memory_id = ? ORDER BY version`)
			.all(id) as MemoryRevision[];
		return revisions.length === 0 ? undefined : revisions;
	}

	pruneExpired(now: number): number {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const removed = Number(this.#db.prepare("DELETE FROM memories WHERE expires_at IS NOT NULL AND expires_at <= ?").run(now).changes);
			this.#db.exec("COMMIT");
			if (removed > 0) this.#invalidateRetrievalCache();
			return removed;
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	delete(id: string): boolean {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const deleted = this.#db.prepare("DELETE FROM memories WHERE id = ?").run(id).changes !== 0;
			if (deleted) this.#db.prepare("DELETE FROM memory_revisions WHERE memory_id = ?").run(id);
			this.#db.exec("COMMIT");
			if (deleted) this.#invalidateRetrievalCache();
			return deleted;
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	retrieve(taskKind: TaskKind, projectId: string | undefined, message: string, options: MemoryRetrievalOptions = {}): MemorySelection[] {
		const measuredAt = options.onMetrics === undefined ? undefined : performance.now();
		const now = Date.now();
		const cacheKey = retrievalCacheKey(taskKind, projectId, message, options, this.indexVersion());
		const cached = this.#cachedSelection(cacheKey, now);
		if (cached !== undefined) {
			if (measuredAt !== undefined) options.onMetrics?.({
				cacheHit: true, elapsedMs: performance.now() - measuredAt,
				candidateQueryMs: 0, fullTextQueryMs: 0, rankingMs: 0,
				candidateCount: cached.candidateCount, fullTextCandidateCount: cached.fullTextCandidateCount,
				selectedCount: cached.selections.length,
				selectedTokenEstimate: cached.selections.reduce((total, { entry }) => total + memoryTokenEstimate(entry), 0),
			});
			return cached.selections;
		}
		const memoryScope = options.memoryScope ?? "task";
		const createScope = (alias?: string) => {
			const column = (name: string) => alias === undefined ? name : `${alias}.${name}`;
			const filters = ["1=1"];
			const parameters: (string | null)[] = [];
			if (memoryScope !== "all") {
				filters.push(`(${column("project_id")} IS NULL OR ${column("project_id")} = ?)`);
				parameters.push(projectId ?? null);
			}
			if (memoryScope === "task" && options.memoryKind !== "profile") {
				filters.push(`(${column("task_kind")} IS NULL OR ${column("task_kind")} = ?)`);
				parameters.push(taskKind);
			}
			if (options.memoryKind !== undefined) {
				filters.push(`${column("kind")} = ?`);
				parameters.push(options.memoryKind);
			}
			return { where: filters.join(" AND "), parameters };
		};
		const scope = createScope();
		const candidateLimit = Math.min(options.candidateLimit ?? MAX_RETRIEVAL_CANDIDATES, MAX_RETRIEVAL_CANDIDATES);
		const candidateStartedAt = measuredAt === undefined ? undefined : performance.now();
		const candidates = memoryScope === "all"
			? this.#db.prepare(`
				SELECT ${SELECT} FROM memories
				WHERE ${scope.where} AND (expires_at IS NULL OR expires_at > ?)
				ORDER BY (project_id IS NOT NULL) DESC, (task_kind IS NOT NULL) DESC, updated_at DESC, rowid DESC LIMIT ?
			`).all(...scope.parameters, now, candidateLimit) as MemoryEntry[]
			: this.#scopedCandidates(memoryScope, projectId, taskKind, options.memoryKind, candidateLimit, now);
		const candidateQueryMs = candidateStartedAt === undefined ? 0 : performance.now() - candidateStartedAt;
		const fullTextStartedAt = measuredAt === undefined ? undefined : performance.now();
		const fullTextQuery = fullTextQueryOf(message);
		const fullTextScope = createScope("m");
		// Keep FTS as the outer loop; SQLite otherwise scans scoped memory rows first for this join.
		const fullTextCandidates = fullTextQuery === undefined ? [] : this.#db.prepare(`
			SELECT ${SEARCH_SELECT} FROM memory_search
			CROSS JOIN memories AS m ON m.rowid = memory_search.rowid
			WHERE memory_search MATCH ? AND ${fullTextScope.where} AND (m.expires_at IS NULL OR m.expires_at > ?)
			ORDER BY bm25(memory_search, 4.0, 1.0, 0.5), m.updated_at DESC, m.rowid DESC
			LIMIT ?
		`).all(fullTextQuery, ...fullTextScope.parameters, now, candidateLimit) as MemoryEntry[];
		const fullTextQueryMs = fullTextStartedAt === undefined ? 0 : performance.now() - fullTextStartedAt;
		const rankingStartedAt = measuredAt === undefined ? undefined : performance.now();
		const fullTextRanks = new Map(fullTextCandidates.map(({ id }, rank) => [id, rank]));
		const candidatesById = new Map(candidates.map((entry) => [entry.id, entry]));
		for (const entry of fullTextCandidates) candidatesById.set(entry.id, entry);
		const query = message.toLowerCase();
		const terms = query.match(/[a-z0-9_]{2,}/g)?.slice(0, 30) ?? [];
		const contextTerms = options.ranking === "source-first"
			? query.match(/[a-z0-9_]{2,}|\p{Script=Han}{2}/gu)?.slice(0, 30) ?? []
			: [];
		const ranked: RankedMemoryCandidate[] = [...candidatesById.values()]
			.map((entry) => {
				const title = entry.title.toLowerCase();
				const titleMatches = query.includes(title) || terms.some((term) => title.includes(term));
				const fullTextMatch = fullTextRanks.has(entry.id);
				const scoped = entry.projectId !== null;
				const task = entry.taskKind !== null;
				const preferred = entry.kind === "profile" || entry.kind === "procedural";
				const content = contextTerms.length === 0 ? "" : entry.content.toLowerCase();
				const contentMatches = contextTerms.some((term) => content.includes(term));
				const matches = titleMatches || fullTextMatch || contentMatches;
				const sourced = options.ranking === "source-first" && entry.kind === "semantic" && entry.source !== "";
				const score = Number(scoped) * 4 + Number(task) * 2 + Number(preferred) + Number(titleMatches) * 4 +
					Number(fullTextMatch) * 4 +
					Number(sourced) * 6 + Number(contentMatches) * 4;
				const reasons = [scoped ? "same_project" : "global", ...(task ? ["same_task"] : []),
					...(titleMatches ? ["title_match"] : []), ...(fullTextMatch ? ["full_text_match"] : []),
					...(preferred ? ["priority_kind"] : []),
					...(sourced ? ["source_evidence"] : []), ...(contentMatches ? ["content_match"] : [])];
				return {
					entry, score, fullTextRank: fullTextRanks.get(entry.id), matches,
					eligible: matches || preferred || sourced, reasons,
					features: options.mmrLambda === 1 ? new Set<string>() : memoryFeaturesOf(entry),
					estimatedTokens: memoryTokenEstimate(entry),
				};
			})
			.sort((left, right) => {
				const scoreOrder = right.score - left.score;
				if (scoreOrder !== 0) return scoreOrder;
				if (left.fullTextRank === undefined) return right.fullTextRank === undefined ? 0 : 1;
				if (right.fullTextRank === undefined) return -1;
				return left.fullTextRank - right.fullTextRank;
			});
		const scopedMemories = ranked.filter(({ entry, matches }) => entry.kind !== "episodic" || matches);
		const relevant = scopedMemories.filter(({ eligible }) => eligible);
		const selected = relevant.length > 0 || candidatesById.size > MAX_SELECTED_MEMORIES ? relevant : scopedMemories;
		const result = diverseSelection(selected, options.limit ?? MAX_SELECTED_MEMORIES,
			options.maxTokens ?? DEFAULT_MEMORY_TOKEN_BUDGET, options.mmrLambda ?? MMR_RELEVANCE_WEIGHT);
		const rankingMs = rankingStartedAt === undefined ? 0 : performance.now() - rankingStartedAt;
		const candidateCount = candidatesById.size;
		this.#retrievalCache.set(cacheKey, {
			selections: result.map(({ entry, reasons }) => ({ id: entry.id, version: entry.version, reasons: [...reasons] })),
			candidateCount,
			fullTextCandidateCount: fullTextCandidates.length,
		}, now);
		if (measuredAt !== undefined) options.onMetrics?.({
			cacheHit: false, elapsedMs: performance.now() - measuredAt, candidateQueryMs, fullTextQueryMs, rankingMs,
			candidateCount, fullTextCandidateCount: fullTextCandidates.length, selectedCount: result.length,
			selectedTokenEstimate: result.reduce((total, { entry }) => total + memoryTokenEstimate(entry), 0),
		});
		return result;
	}

	#cachedSelection(cacheKey: string, now: number): ResolvedMemoryRetrieval | undefined {
		const cached = this.#retrievalCache.get(cacheKey, now);
		if (cached === undefined) return undefined;
		if (cached.selections.length === 0) return { ...cached, selections: [] };
		const placeholders = cached.selections.map(() => "?").join(", ");
		const current = this.#db.prepare(`SELECT ${SELECT} FROM memories WHERE id IN (${placeholders}) AND (expires_at IS NULL OR expires_at > ?)`)
			.all(...cached.selections.map(({ id }) => id), now) as MemoryEntry[];
		const entries = new Map(current.map((entry) => [entry.id, entry]));
		const selections: MemorySelection[] = [];
		for (const reference of cached.selections) {
			const entry = entries.get(reference.id);
			if (entry === undefined || entry.version !== reference.version) {
				this.#retrievalCache.delete(cacheKey);
				return undefined;
			}
			selections.push({ entry, reasons: [...reference.reasons] });
		}
		return { ...cached, selections };
	}

	#scopedCandidates(
		memoryScope: "task" | "project",
		projectId: string | undefined,
		taskKind: TaskKind,
		memoryKind: MemoryKind | undefined,
		candidateLimit: number,
		now: number,
	): MemoryEntry[] {
		const candidates: MemoryEntry[] = [];
		for (const bucket of memoryScopeBuckets(memoryScope, projectId, taskKind, memoryKind)) {
			const remaining = candidateLimit - candidates.length;
			if (remaining === 0) return candidates;
			const matches = this.#db.prepare(`
				SELECT ${SELECT} FROM memories
				WHERE ${bucket.where} AND (expires_at IS NULL OR expires_at > ?)
				ORDER BY updated_at DESC, rowid DESC LIMIT ?
			`).all(...bucket.parameters, now, remaining) as MemoryEntry[];
			candidates.push(...matches);
		}
		return candidates;
	}

	#invalidateRetrievalCache(): void {
		this.#retrievalCache.clear();
	}

	#recordRevision(memoryId: string, version: number, draft: MemoryDraft, reason: string, changedAt: number): void {
		const { kind, projectId, taskKind, title, content, source, sourceType, sourceRef, sourceQuote, sourceRevision } = draft;
		this.#db.prepare(`
			INSERT INTO memory_revisions (
				memory_id, version, kind, project_id, task_kind, title, content, source,
				source_type, source_ref, source_quote, source_revision, expires_at, reason, changed_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`).run(memoryId, version, kind, projectId, taskKind, title, content, source, sourceType, sourceRef, sourceQuote,
			sourceRevision, draft.expiresAt ?? null, reason, changedAt);
	}
}

function memorySummaryScopeKey(scope: MemorySummaryScope): string {
	const project = scope.projectId ?? "";
	const task = scope.taskKind ?? "";
	return project.length + ":" + project + task.length + ":" + task;
}

function memoryScopeBuckets(
	memoryScope: "task" | "project",
	projectId: string | undefined,
	taskKind: TaskKind,
	memoryKind: MemoryKind | undefined,
): MemoryScopeBucket[] {
	const projectBuckets = projectId === undefined
		? [{ where: "project_id IS NULL", parameters: [] as (string | null)[] }]
		: [
			{ where: "project_id = ?", parameters: [projectId] },
			{ where: "project_id IS NULL", parameters: [] as (string | null)[] },
		];
	const taskBuckets = memoryScope === "task"
		? memoryKind === "profile"
			? [
				{ where: "task_kind = ?", parameters: [taskKind] },
				{ where: "task_kind IS NOT NULL AND task_kind <> ?", parameters: [taskKind] },
				{ where: "task_kind IS NULL", parameters: [] as (string | null)[] },
			]
			: [
				{ where: "task_kind = ?", parameters: [taskKind] },
				{ where: "task_kind IS NULL", parameters: [] as (string | null)[] },
			]
		: [
			{ where: "task_kind IS NOT NULL", parameters: [] as (string | null)[] },
			{ where: "task_kind IS NULL", parameters: [] as (string | null)[] },
		];
	return projectBuckets.flatMap((projectBucket) => taskBuckets.map((taskBucket) => ({
		where: `${projectBucket.where} AND ${taskBucket.where}${memoryKind === undefined ? "" : " AND kind = ?"}`,
		parameters: [...projectBucket.parameters, ...taskBucket.parameters, ...(memoryKind === undefined ? [] : [memoryKind])],
	})));
}

function retrievalCacheKey(
	taskKind: TaskKind, projectId: string | undefined, message: string, options: MemoryRetrievalOptions, memoryIndexVersion: number,
): string {
	const profileVersion = options.profileVersion === undefined ? "profile:none" : `profile:${options.profileVersion}`;
	const values = [
		OWNER_PROFILE_ID,
		taskKind,
		projectId === undefined ? "project:none" : `project:some:${projectId}`,
		message.trim().toLowerCase().replace(/\s+/g, " "),
		profileVersion,
		`index:${memoryIndexVersion}`,
		`policy:${RETRIEVAL_POLICY_VERSION}`,
		options.ranking === undefined ? "ranking:none" : `ranking:${options.ranking}`,
		options.limit === undefined ? "limit:none" : `limit:${options.limit}`,
		options.maxTokens === undefined ? "tokens:none" : `tokens:${options.maxTokens}`,
		options.candidateLimit === undefined ? "candidates:none" : `candidates:${options.candidateLimit}`,
		options.memoryScope === undefined ? "scope:none" : `scope:${options.memoryScope}`,
		options.memoryKind === undefined ? "kind:none" : `kind:${options.memoryKind}`,
		options.mmrLambda === undefined ? "lambda:none" : `lambda:${options.mmrLambda}`,
	];
	return values.map((value) => `${value.length}:${value}`).join("");
}

function diverseSelection(ranked: RankedMemoryCandidate[], limit: number, maxTokens: number, mmrLambda: number): MemorySelection[] {
	const relevanceScale = Math.max(1, ...ranked.map(({ score }) => score));
	let remaining = ranked;
	const selected: RankedMemoryCandidate[] = [];
	const maximumCount = Math.min(limit, MAX_SELECTED_MEMORIES);
	let remainingTokens = maxTokens;
	while (selected.length < maximumCount && remaining.length > 0) {
		let best: RankedMemoryCandidate | undefined;
		let bestScore = Number.NEGATIVE_INFINITY;
		for (const candidate of remaining) {
			if (candidate.estimatedTokens > remainingTokens) continue;
			let redundancy = 0;
			if (mmrLambda !== 1) {
				for (const prior of selected) redundancy = Math.max(redundancy, featureSimilarity(candidate.features, prior.features));
			}
			const score = mmrLambda * candidate.score / relevanceScale - (1 - mmrLambda) * redundancy;
			if (score > bestScore) {
				best = candidate;
				bestScore = score;
			}
		}
		if (best === undefined) break;
		selected.push(best);
		remainingTokens -= best.estimatedTokens;
		remaining = remaining.filter(({ entry }) => entry.id !== best.entry.id);
	}
	return selected.map(({ entry, reasons }) => ({ entry, reasons }));
}

function memoryTokenEstimate(entry: MemoryEntry): number {
	const payload = JSON.stringify({ kind: entry.kind, title: entry.title, content: entry.content, source: entry.source });
	let cjkCharacters = 0;
	let otherCharacters = 0;
	for (const character of payload) {
		if (CJK_CHARACTER.test(character)) cjkCharacters++;
		else otherCharacters++;
	}
	return Math.ceil(cjkCharacters + otherCharacters / 4) + 1;
}

function memoryFeaturesOf(entry: MemoryEntry): Set<string> {
	const words = `${entry.title} ${entry.content}`.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
	const features = new Set<string>();
	for (const word of words) {
		const characters = Array.from(word);
		if (characters.length < 3) features.add(word);
		else for (let index = 0; index <= characters.length - 3; index++) {
			features.add(characters.slice(index, index + 3).join(""));
		}
	}
	return features;
}

function featureSimilarity(left: Set<string>, right: Set<string>): number {
	let intersection = 0;
	for (const feature of left) if (right.has(feature)) intersection++;
	const union = left.size + right.size - intersection;
	return union === 0 ? 0 : intersection / union;
}

function fullTextQueryOf(message: string): string | undefined {
	const words = message.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
	const phrases = new Set<string>();
	for (const word of words) {
		const characters = Array.from(word.slice(0, 300));
		for (let index = 0; index <= characters.length - 3; index++) {
			phrases.add(`"${characters.slice(index, index + 3).join("")}"`);
			if (phrases.size === 30) return [...phrases].join(" OR ");
		}
	}
	return phrases.size === 0 ? undefined : [...phrases].join(" OR ");
}

export function memoryDraftOf(value: unknown): MemoryDraft | undefined {
	if (value === null || typeof value !== "object" || !("kind" in value) ||
		(value.kind !== "profile" && value.kind !== "semantic" && value.kind !== "episodic" &&
			value.kind !== "procedural")) return undefined;
	const projectId = "projectId" in value ? value.projectId : null;
	const taskKind = "taskKind" in value ? value.taskKind : null;
	const source = "source" in value ? value.source : "";
	const sourceType = "sourceType" in value ? value.sourceType :
		value.kind === "profile" ? "user" : value.kind === "semantic" ? "source" :
			value.kind === "episodic" ? "answer" : "trajectory";
	const sourceRef = "sourceRef" in value ? value.sourceRef :
		typeof source === "string" && source.trim() !== "" ? source.trim() : null;
	const sourceQuote = "sourceQuote" in value ? value.sourceQuote : "";
	const sourceRevision = "sourceRevision" in value ? value.sourceRevision : null;
	const expiresAt = "expiresAt" in value ? value.expiresAt : null;
	if (
		(projectId !== null && (typeof projectId !== "string" || projectId.trim() === "" || projectId.length > 512)) ||
		(projectId === null && value.kind !== "profile" && value.kind !== "procedural") ||
		(taskKind !== null && taskKind !== "conversation" && taskKind !== "java-research" && taskKind !== "repo-research" &&
			taskKind !== "repo-coding" && taskKind !== "calendar") ||
		!("title" in value) || typeof value.title !== "string" || value.title.trim() === "" || value.title.length > 120 ||
		!("content" in value) || typeof value.content !== "string" || value.content.trim() === "" || value.content.length > 1000 ||
		typeof source !== "string" || source.length > 300 ||
		(sourceType !== "user" && sourceType !== "source" && sourceType !== "answer" && sourceType !== "trajectory") ||
		(sourceRef !== null && (typeof sourceRef !== "string" || sourceRef.trim() === "" || sourceRef.length > 512)) ||
		typeof sourceQuote !== "string" || sourceQuote.length > 1000 ||
		(sourceRevision !== null && (typeof sourceRevision !== "string" || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(sourceRevision)))
		|| (expiresAt !== null && (typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt < 0))
	) return undefined;
	return { kind: value.kind, projectId: projectId?.trim() ?? null, taskKind, title: value.title.trim(),
		content: value.content.trim(), source: source.trim(), sourceType, sourceRef: sourceRef?.trim() ?? null,
		sourceQuote: sourceQuote.trim(), sourceRevision, expiresAt };
}
