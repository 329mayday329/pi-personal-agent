// Binds a directed Maven test and Git delivery to one reviewed workspace diff.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type CodingWorkspace, workspaceGit } from "./coding-workspace.ts";
import { CODING_TEST_REQUEST, CODING_TEST_STATUS, type TurnTools, toolError } from "./runtime-tools.ts";

type MavenSelection = { module: string; test: string };
type TestResult = { kind: "passed" | "failed" | "no_tests"; count: number };
type Receipt = {
	id: string;
	workspaceId: string;
	digest: string;
	selection: MavenSelection;
	status: "pending" | "running" | "interrupted" | TestResult["kind"];
	count: number;
};
type TestRunner = (workspaceRoot: string, selection: MavenSelection) => Promise<TestResult>;

export class CodingTests {
	readonly #db: DatabaseSync;
	readonly #snapshotRoot: string;
	readonly #run: TestRunner;

	constructor(database: string, snapshotRoot: string, run: TestRunner) {
		this.#db = new DatabaseSync(database);
		this.#snapshotRoot = snapshotRoot;
		this.#db.exec(`
			CREATE TABLE IF NOT EXISTS coding_test_requests (
				id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, digest TEXT NOT NULL,
				module TEXT NOT NULL, test TEXT NOT NULL, status TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0
			);
			UPDATE coding_test_requests SET status = 'interrupted' WHERE status = 'running';
		`);
		this.#run = run;
	}

	async reconcile(): Promise<void> {
		await rm(this.#snapshotRoot, { recursive: true, force: true });
		await mkdir(this.#snapshotRoot, { recursive: true, mode: 0o700 });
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
		const row = this.#db.prepare("SELECT * FROM coding_test_requests WHERE id = ? AND workspace_id = ?")
			.get(id, workspace.reference.id) as ReceiptRow | undefined;
		return row && receiptOf(row);
	}

	async approve(workspace: CodingWorkspace, id: string, digest: string): Promise<
		{ kind: "receipt"; receipt: Receipt } | { kind: "conflict"; reason: string } | undefined
	> {
		const receipt = this.get(workspace, id);
		if (!receipt) return undefined;
		if (receipt.digest !== digest || await digestOf(workspace) !== digest) return { kind: "conflict", reason: "workspace_changed" };
		if (receipt.status !== "pending") return { kind: "receipt", receipt };
		this.#db.prepare("UPDATE coding_test_requests SET status = 'running' WHERE id = ?").run(id);
		let result: TestResult;
		const snapshot = join(this.#snapshotRoot, receipt.id);
		try {
			await mkdir(this.#snapshotRoot, { recursive: true, mode: 0o700 });
			await workspace.createTestSnapshot(snapshot);
			result = await digestOf(workspace) === digest
				? await this.#run(snapshot, receipt.selection)
				: { kind: "failed", count: 0 };
		} catch {
			result = { kind: "failed", count: 0 };
		} finally {
			await rm(snapshot, { recursive: true, force: true });
		}
		if (await digestOf(workspace) !== digest) result = { kind: "failed", count: result.count };
		this.#db.prepare("UPDATE coding_test_requests SET status = ?, count = ? WHERE id = ?").run(result.kind, result.count, id);
		return { kind: "receipt", receipt: { ...receipt, status: result.kind, count: result.count } };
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

export async function mavenRunner(java: string, mavenHome: string, cache: string): Promise<TestRunner> {
	const boot = (await readdir(join(mavenHome, "boot"))).find((entry) => /^plexus-classworlds-.+\.jar$/.test(entry));
	if (boot === undefined) throw new Error("Maven classworlds launcher is missing.");
	const env = {
		PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
	};
	return (workspaceRoot, selection) => new Promise((resolve) => {
		const selected = selection.test.split("#", 1)[0]!.split(".").at(-1)!;
		execFile(java, [
			"-classpath", join(mavenHome, "boot", boot),
			`-Dclassworlds.conf=${join(mavenHome, "bin", "m2.conf")}`,
			`-Dmaven.home=${mavenHome}`, `-Dmaven.multiModuleProjectDirectory=${workspaceRoot}`,
			`-Duser.home=${join(workspaceRoot, "..")}`, "org.codehaus.plexus.classworlds.launcher.Launcher",
			"-B", "-o", "-ntp", "-Dstyle.color=never", `-Dmaven.repo.local=${cache}`, "-pl", `:${selection.module}`, "-am",
			`-Dtest=${selection.test}`, "-Dsurefire.failIfNoSpecifiedTests=false", "test",
		], {
			cwd: workspaceRoot, env, windowsHide: true, timeout: 180_000, maxBuffer: 4 * 1024 * 1024,
		}, (error, stdout) => {
			let count = 0;
			for (const match of stdout.matchAll(/Tests run: (\d+), Failures: \d+, Errors: \d+, Skipped: (\d+), Time elapsed: .* -- in ([\w.$]+)/g)) {
				if (match[3]?.split(".").at(-1) === selected) count += Number(match[1]) - Number(match[2]);
			}
			resolve({ kind: error ? "failed" : count > 0 ? "passed" : "no_tests", count });
		});
	});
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
};

function receiptOf(row: ReceiptRow): Receipt {
	return {
		id: row.id,
		workspaceId: row.workspace_id,
		digest: row.digest,
		selection: { module: row.module, test: row.test },
		status: row.status,
		count: row.count,
	};
}
