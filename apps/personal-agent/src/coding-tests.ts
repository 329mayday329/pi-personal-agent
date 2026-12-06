// Binds a directed Maven test and Git delivery to one reviewed workspace diff.

import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type CodingWorkspace, type CodingWorkspaces, workspaceGit } from "./coding-workspace.ts";
import { CODING_TEST_REQUEST, CODING_TEST_STATUS, type TurnTools, toolError } from "./runtime-tools.ts";
import {
	sandboxExecutionSummary, sandboxExecutionSummaryOf,
	type SandboxExecution, type SandboxExecutionSummary, type SandboxRunContext,
} from "./sandbox-result.ts";

export type MavenSelection = { module: string; test: string };
export type TestResult = { kind: "passed" | "failed" | "no_tests"; count: number; execution?: SandboxExecution };
export type CodingTestRecovery = { testId: string; workspaceId: string; outcome: TestResult["kind"]; sandbox?: SandboxExecutionSummary };
export type CodingTestRuntime = {
	reconcile(): Promise<void>;
	run(workspaceRoot: string, selection: MavenSelection, context: SandboxRunContext): Promise<TestResult>;
};
type Receipt = {
	id: string;
	workspaceId: string;
	digest: string;
	selection: MavenSelection;
	status: "pending" | "running" | "interrupted" | TestResult["kind"];
	count: number;
	execution?: SandboxExecution;
};

export class CodingTests {
	readonly #db: DatabaseSync;
	readonly #snapshotRoot: string;
	readonly #runtime: CodingTestRuntime;

	constructor(database: string, snapshotRoot: string, runtime: CodingTestRuntime) {
		this.#db = new DatabaseSync(database);
		this.#snapshotRoot = snapshotRoot;
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS coding_test_requests (
				id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, digest TEXT NOT NULL,
				module TEXT NOT NULL, test TEXT NOT NULL, status TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0
			);
			CREATE TABLE IF NOT EXISTS coding_test_execution_results (
				test_id TEXT PRIMARY KEY REFERENCES coding_test_requests(id), execution TEXT NOT NULL
			);
			UPDATE coding_test_requests SET status = 'interrupted' WHERE status = 'running';
		`);
		this.#runtime = runtime;
	}

	async reconcile(): Promise<void> {
		await this.#runtime.reconcile();
		await rm(this.#snapshotRoot, { recursive: true, force: true });
		await mkdir(this.#snapshotRoot, { recursive: true, mode: 0o700 });
	}

	async recoverAfterRestart(
		workspaces: CodingWorkspaces, runIdForTest: (testId: string) => string | undefined,
	): Promise<CodingTestRecovery[]> {
		const requests = this.#db.prepare(`
			SELECT request.id, request.workspace_id, request.digest, request.status, result.execution
			FROM coding_test_requests AS request
			LEFT JOIN coding_test_execution_results AS result ON result.test_id = request.id
			WHERE request.status IN ('interrupted', 'passed', 'failed', 'no_tests') ORDER BY request.rowid
		`).all() as RecoveryRequestRow[];
		const recovered: CodingTestRecovery[] = [];
		for (const request of requests) {
			let outcome: TestResult["kind"];
			let sandbox: SandboxExecutionSummary | undefined;
			if (request.status === "interrupted") {
				const workspace = await workspaces.get(request.workspace_id);
				if (workspace === undefined || await digestOf(workspace) !== request.digest) {
					this.#db.prepare("UPDATE coding_test_requests SET status = 'failed', count = 0 WHERE id = ?")
						.run(request.id);
					outcome = "failed";
				} else {
					const resumed = await this.approve(workspace, request.id, request.digest, runIdForTest(request.id));
					if (resumed?.kind === "receipt") {
						switch (resumed.receipt.status) {
							case "passed":
							case "failed":
							case "no_tests":
								outcome = resumed.receipt.status;
								if (resumed.receipt.execution !== undefined) {
									sandbox = sandboxExecutionSummary(resumed.receipt.execution);
								}
								break;
							default:
								this.#db.prepare("UPDATE coding_test_requests SET status = 'failed', count = 0 WHERE id = ?")
									.run(request.id);
								outcome = "failed";
						}
					} else {
						this.#db.prepare("UPDATE coding_test_requests SET status = 'failed', count = 0 WHERE id = ?")
							.run(request.id);
						outcome = "failed";
					}
				}
			} else if (request.status === "passed") {
				const workspace = await workspaces.get(request.workspace_id);
				if (workspace === undefined || await digestOf(workspace) !== request.digest) {
					this.#db.prepare("UPDATE coding_test_requests SET status = 'failed', count = 0 WHERE id = ?")
						.run(request.id);
					outcome = "failed";
				} else {
					outcome = "passed";
					sandbox = storedSandboxSummary(request.execution);
				}
			} else {
				outcome = request.status;
				sandbox = storedSandboxSummary(request.execution);
			}
			recovered.push({ testId: request.id, workspaceId: request.workspace_id, outcome, ...(sandbox === undefined ? {} : { sandbox }) });
		}
		return recovered;
	}

	close(): void {
		this.#db.close();
	}

	tools(workspace: CodingWorkspace): TurnTools {
		const base = workspace.tools();
		return {
			names: [...base.names, CODING_TEST_REQUEST, CODING_TEST_STATUS],
			invoke: async (name, args) => {
				if (name === CODING_TEST_REQUEST) {
					const selection = selectionOf(args);
					if (!selection) return toolError("invalid_test_selection");
					const receipt = await this.request(workspace, selection);
					return { text: JSON.stringify(receipt) };
				}
				if (name === CODING_TEST_STATUS) {
					if (args === null || typeof args !== "object" || !("testId" in args) || typeof args.testId !== "string") {
						return toolError("invalid_test_id");
					}
					const receipt = this.get(workspace, args.testId);
					return receipt ? { text: JSON.stringify(receipt) } : toolError("test_not_found");
				}
				return base.invoke(name, args);
			},
		};
	}

	async request(workspace: CodingWorkspace, selection: MavenSelection): Promise<Receipt> {
		const digest = await digestOf(workspace);
		const workspaceId = workspace.reference.id;
		const pending = this.#db.prepare(`
			SELECT * FROM coding_test_requests
			WHERE workspace_id = ? AND digest = ? AND module = ? AND test = ? AND status = 'pending'
			ORDER BY rowid LIMIT 1
		`).get(workspaceId, digest, selection.module, selection.test) as ReceiptRow | undefined;
		if (pending !== undefined) return receiptOf(pending);
		const { module, test } = selection;
		const id = randomUUID();
		this.#db.prepare(`
			INSERT INTO coding_test_requests (id, workspace_id, digest, module, test, status) VALUES (?, ?, ?, ?, ?, 'pending')
		`).run(id, workspaceId, digest, module, test);
		return { id, workspaceId, digest, selection, status: "pending", count: 0 };
	}

	get(workspace: CodingWorkspace, id: string): Receipt | undefined {
		const row = this.#db.prepare(`
			SELECT request.*, result.execution FROM coding_test_requests AS request
			LEFT JOIN coding_test_execution_results AS result ON result.test_id = request.id
			WHERE request.id = ? AND request.workspace_id = ?
		`)
			.get(id, workspace.reference.id) as ReceiptRow | undefined;
		return row && receiptOf(row);
	}

	async approve(workspace: CodingWorkspace, id: string, digest: string, runId?: string): Promise<
		{ kind: "receipt"; receipt: Receipt } | { kind: "conflict"; reason: string } | undefined
	> {
		const receipt = this.get(workspace, id);
		if (!receipt) return undefined;
		if (receipt.digest !== digest || await digestOf(workspace) !== digest) return { kind: "conflict", reason: "workspace_changed" };
		if (receipt.status !== "pending" && receipt.status !== "interrupted") return { kind: "receipt", receipt };
		this.#db.prepare("UPDATE coding_test_requests SET status = 'running' WHERE id = ?").run(id);
		let result: TestResult;
		const snapshot = join(this.#snapshotRoot, receipt.id);
		try {
			await mkdir(this.#snapshotRoot, { recursive: true, mode: 0o700 });
			await workspace.createTestSnapshot(snapshot);
			if (await digestOf(workspace) === digest) {
				result = await this.#runtime.run(snapshot, receipt.selection, {
					attemptId: randomUUID(),
					sandboxId: randomUUID(),
					testId: receipt.id,
					...(runId === undefined ? {} : { runId }),
					workspaceId: workspace.reference.id,
					baselineCommit: workspace.reference.baseline,
					workspaceDigest: receipt.digest,
					approvedDigest: receipt.digest,
				});
			} else result = { kind: "failed", count: 0 };
		} catch {
			result = { kind: "failed", count: 0 };
		} finally {
			await rm(snapshot, { recursive: true, force: true });
		}
		if (await digestOf(workspace) !== digest) result = { ...result, kind: "failed" };
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			this.#db.prepare("UPDATE coding_test_requests SET status = ?, count = ? WHERE id = ?").run(result.kind, result.count, id);
			if (result.execution !== undefined) {
				this.#db.prepare(`
					INSERT INTO coding_test_execution_results (test_id, execution) VALUES (?, ?)
					ON CONFLICT(test_id) DO UPDATE SET execution = excluded.execution
				`).run(id, JSON.stringify(result.execution));
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
		return {
			kind: "receipt",
			receipt: {
				...receipt, status: result.kind, count: result.count,
				...(result.execution === undefined ? {} : { execution: result.execution }),
			},
		};
	}

	async commit(workspace: CodingWorkspace, id: string, message: string): Promise<
		{ kind: "committed"; revision: string } | { kind: "conflict"; reason: string }
	> {
		const receipt = this.get(workspace, id);
		if (receipt?.status !== "passed") return { kind: "conflict", reason: "passing_test_required" };
		if (await digestOf(workspace) !== receipt.digest) return { kind: "conflict", reason: "workspace_changed" };
		const args = ["diff", "--name-only", "-z", "HEAD", "--"];
		const paths = (await workspaceGit(workspace.root, args)).split("\0").filter(Boolean);
		if (paths.length === 0) return { kind: "conflict", reason: "no_pending_changes" };
		if (paths.some((path) => !workspace.isSource(path))) return { kind: "conflict", reason: "change_outside_java_sources" };
		const index = await workspaceGit(workspace.root, ["diff", "--cached", "--name-only", "-z", "HEAD", "--"]);
		if (index !== "") return { kind: "conflict", reason: "staged_changes_exist" };
		await workspaceGit(workspace.root, ["commit", "--only", "--no-gpg-sign", "-m", message, "--", ...paths]);
		return { kind: "committed", revision: (await workspaceGit(workspace.root, ["rev-parse", "HEAD"])).trim() };
	}
}

export function selectionOf(value: unknown): MavenSelection | undefined {
	if (value === null || typeof value !== "object" || !("module" in value) || !("test" in value)) return undefined;
	const { module, test } = value;
	if (typeof module !== "string" || module.length > 100 || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(module)) return undefined;
	if (typeof test !== "string" || test.length > 180 || !/^(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*(?:#[A-Za-z_$][\w$]*)?$/.test(test)) {
		return undefined;
	}
	return { module, test };
}

async function digestOf(workspace: CodingWorkspace): Promise<string> {
	return workspace.digest();
}

type ReceiptRow = {
	id: string;
	workspace_id: string;
	digest: string;
	module: string;
	test: string;
	status: Receipt["status"];
	count: number;
	execution?: string | null;
};

type RecoveryRequestRow = {
	id: string;
	workspace_id: string;
	digest: string;
	status: CodingTestRecovery["outcome"] | "interrupted";
	execution: string | null;
};

function storedSandboxSummary(execution: string | null): SandboxExecutionSummary | undefined {
	if (execution === null) return undefined;
	return sandboxExecutionSummaryOf(JSON.parse(execution) as unknown);
}

function receiptOf(row: ReceiptRow): Receipt {
	return {
		id: row.id,
		workspaceId: row.workspace_id,
		digest: row.digest,
		selection: { module: row.module, test: row.test },
		status: row.status,
		count: row.count,
		...(row.execution === null || row.execution === undefined ? {} : { execution: JSON.parse(row.execution) as SandboxExecution }),
	};
}
