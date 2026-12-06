// Creates a private, versioned coding workspace and applies reviewed source replacements.

import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { devNull } from "node:os";
import { join, resolve, sep } from "node:path";
import {
	CODING_DIFF, CODING_PATCH_APPLY, CODING_PATCH_PREVIEW, CODING_STATUS, type ToolOutput, type TurnTools, toolError,
} from "./runtime-tools.ts";
import { ToolRouter } from "./tool-router.ts";

const MAX_SOURCE = 128 * 1024;
const SOURCE_PATH = /^(?:[A-Za-z0-9_$-][A-Za-z0-9_$.\-]*\/)*src\/(?:main|test)\/java\/(?:[A-Za-z0-9_$-]+\/)*[A-Za-z0-9_$-]+\.java$/;
const SKIP = new Set([".git", ".idea", ".work", ".artifacts", "node_modules", "target", "dist", "build", "__pycache__", ".venv"]);
const SENSITIVE_FILE = /^\.env(?:\.|$)|\.(?:pem|key|p12|jks)$/i;
const CREDENTIAL_PATTERNS = [
	/-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/,
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
	/\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
	/\bgithub_pat_[A-Za-z0-9_]{30,}\b/,
	/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
	/\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
];
const WORKSPACE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export type WorkspaceReference = { id: string; baseline: string; projectId: string } & (
	{ source: "git"; sourceRevision?: string } | { source: "snapshot" }
);
type Patch = { id: string; path: string; original: string | null; contents: string };

export class CodingWorkspaces {
	readonly #root: string;
	readonly #repositories: ReadonlyMap<string, string>;
	readonly #active = new Set<string>();

	constructor(root: string, repositories: ReadonlyMap<string, string>) {
		this.#root = resolve(root);
		this.#repositories = repositories;
	}

	async checkout(projectId: string, workspaceId?: string): Promise<CodingWorkspace | undefined> {
		const source = this.#repositories.get(projectId);
		if (source === undefined) return undefined;
		if (workspaceId !== undefined) {
			if (!WORKSPACE_ID.test(workspaceId)) return undefined;
			const workspace = await this.get(workspaceId);
			if (workspace !== undefined) return workspace.reference.projectId === projectId ? workspace : undefined;
		}
		const id = workspaceId ?? randomUUID();
		const directory = join(this.#root, id);
		const staging = join(this.#root, `.${id}.${randomUUID()}.tmp`);
		const tree = join(staging, "repository");
		await mkdir(this.#root, { recursive: true, mode: 0o700 });
		await mkdir(staging, { mode: 0o700 });
		try {
			const gitBacked = await fileInfo(join(source, ".git")) !== undefined;
			let sourceRevision: string | undefined;
			let copied: string[];
			if (gitBacked) {
				sourceRevision = (await workspaceGit(source, ["rev-parse", "--verify", "HEAD"])).trim();
				const sourceTree = join(staging, "source");
				await workspaceGit(staging, ["clone", "--no-local", "--no-checkout", "--depth=1", "--template=", "--", source, sourceTree]);
				await workspaceGit(sourceTree, ["checkout", "--detach", sourceRevision]);
				await mkdir(tree);
				copied = await copySnapshot(sourceTree, tree);
				await rm(sourceTree, { recursive: true });
			} else {
				await mkdir(tree);
				copied = await copySnapshot(source, tree);
			}
			await workspaceGit(tree, ["init", "--initial-branch=baseline", "--template="]);
			await workspaceGit(tree, ["add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"],
				copied.map((path) => `:(literal)${path}\0`).join(""));
			await workspaceGit(tree, ["commit", "--no-gpg-sign", "-m", "保存经过筛选的源代码基线"]);
			const baseline = (await workspaceGit(tree, ["rev-parse", "--verify", "HEAD"])).trim();
			const ref: WorkspaceReference = sourceRevision === undefined
				? { id, projectId, baseline, source: "snapshot" }
				: { id, projectId, baseline, source: "git", sourceRevision };
			await writeFile(join(staging, "workspace.json"), JSON.stringify(ref), { flag: "wx" });
			await rename(staging, directory);
			return new CodingWorkspace(join(directory, "repository"), ref);
		} catch (error) {
			// The staging directory belongs to this incomplete workspace initialization.
			await rm(staging, { recursive: true, force: true });
			throw error;
		}
	}

	async get(id: string): Promise<CodingWorkspace | undefined> {
		if (!WORKSPACE_ID.test(id)) return undefined;
		const directory = join(this.#root, id);
		const manifest = join(directory, "workspace.json");
		if (await fileInfo(manifest) === undefined) return undefined;
		const ref = JSON.parse(await readFile(manifest, "utf8")) as WorkspaceReference;
		return new CodingWorkspace(join(directory, "repository"), ref);
	}

	async use<T>(workspace: CodingWorkspace, run: () => Promise<T>): Promise<T | undefined> {
		const id = workspace.reference.id;
		if (this.#active.has(id)) return undefined;
		this.#active.add(id);
		try {
			return await run();
		} finally {
			this.#active.delete(id);
		}
	}
}

export class CodingWorkspace {
	readonly root: string;
	readonly reference: WorkspaceReference;
	readonly router: ToolRouter;
	readonly #patches = new Map<string, Patch>();

	constructor(root: string, reference: WorkspaceReference) {
		this.root = root;
		this.reference = reference;
		this.router = new ToolRouter(root);
	}

	tools(): TurnTools {
		const readTools = this.router.repositoryTools();
		return {
			names: [...readTools.names, CODING_STATUS, CODING_DIFF, CODING_PATCH_PREVIEW, CODING_PATCH_APPLY],
			invoke: async (name, args) => {
				switch (name) {
					case CODING_STATUS: return { text: (await this.diff(["--stat"])).trim() || "工作区与基线一致。" };
					case CODING_DIFF: return { text: await this.diff() };
					case CODING_PATCH_PREVIEW: return this.#preview(args);
					case CODING_PATCH_APPLY: return this.#apply(args);
					default: return readTools.invoke(name, args);
				}
			},
		};
	}

	async diff(options: string[] = []): Promise<string> {
		return workspaceGit(this.root, ["diff", "--no-ext-diff", "--no-textconv", ...options, this.reference.baseline, "--"]);
	}

	async digest(): Promise<string> {
		return createHash("sha256").update(this.reference.baseline).update(await this.diff(["--binary"])).digest("hex");
	}

	async createTestSnapshot(target: string): Promise<void> {
		await mkdir(target, { mode: 0o700 });
		const files = await copySnapshot(this.root, target);
		await workspaceGit(target, ["init", "--initial-branch=approved-test", "--template="]);
		await workspaceGit(target, ["add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"],
			files.map((path) => `:(literal)${path}\0`).join(""));
		await workspaceGit(target, ["commit", "--no-gpg-sign", "-m", "保存获批测试快照"]);
	}

	isSource(path: string): boolean {
		return path.length <= 300 && SOURCE_PATH.test(path);
	}

	async #preview(args: unknown): Promise<ToolOutput> {
		if (args === null || typeof args !== "object" || !("path" in args) || typeof args.path !== "string" ||
			!("before" in args) || (args.before !== null && (typeof args.before !== "string" || args.before.length === 0)) ||
			!("after" in args) || typeof args.after !== "string" || args.after.length > MAX_SOURCE ||
			(typeof args.before === "string" && args.before.length > MAX_SOURCE)) return toolError("invalid_patch");
		const path = await this.#sourcePath(args.path);
		if (path === undefined) return toolError("invalid_source");
		const original = await sourceText(path);
		if (original === undefined || (original === null) !== (args.before === null)) return toolError("patch_base_mismatch");
		let contents = args.after;
		if (original !== null && args.before !== null) {
			const normalized = original.replace(/\r\n/g, "\n");
			const before = args.before.replace(/\r\n/g, "\n");
			const at = normalized.indexOf(before);
			if (at === -1 || at !== normalized.lastIndexOf(before)) return toolError("patch_context_not_unique");
			contents = `${normalized.slice(0, at)}${args.after.replace(/\r\n/g, "\n")}${normalized.slice(at + before.length)}`;
			if (original.includes("\r\n")) contents = contents.replace(/\n/g, "\r\n");
		}
		if (Buffer.byteLength(contents) > MAX_SOURCE || contents === original || contents === "") return toolError("invalid_patch");
		if (this.#patches.size >= 20) return toolError("patch_preview_limit");
		const id = randomUUID();
		this.#patches.set(id, { id, path: args.path, original, contents });
		return { text: JSON.stringify({ patchId: id, path: args.path, before: args.before, after: args.after }) };
	}

	async #apply(args: unknown): Promise<ToolOutput> {
		if (args === null || typeof args !== "object" || !("patchId" in args) || typeof args.patchId !== "string") return toolError("invalid_patch");
		const patch = this.#patches.get(args.patchId);
		if (patch === undefined) return toolError("patch_not_found");
		const path = await this.#sourcePath(patch.path);
		if (path === undefined) return toolError("invalid_source");
		if (await sourceText(path) !== patch.original) return toolError("patch_base_mismatch");
		if (patch.original === null) {
			await writeFile(path, patch.contents, { flag: "wx" });
			try {
				await workspaceGit(this.root, ["add", "-f", "-N", "--", patch.path]);
			} catch (error) {
				await rm(path);
				throw error;
			}
		} else {
			const staging = `${path}.${patch.id}.tmp`;
			await writeFile(staging, patch.contents, { flag: "wx" });
			try {
				await rename(staging, path);
			} catch (error) {
				await rm(staging);
				throw error;
			}
		}
		this.#patches.delete(patch.id);
		return { text: JSON.stringify({ patchId: patch.id, path: patch.path, sha256: createHash("sha256").update(patch.contents).digest("hex") }) };
	}

	async #sourcePath(requested: string): Promise<string | undefined> {
		if (!this.isSource(requested)) return undefined;
		let current = this.root;
		const parts = requested.split("/");
		for (const [index, part] of parts.entries()) {
			current = join(current, part);
			const info = await fileInfo(current);
			if (index === parts.length - 1) return info === undefined || info.isFile() ? current : undefined;
			if (!info?.isDirectory()) return undefined;
		}
		return undefined;
	}
}

export function workspaceGit(cwd: string, args: string[], input?: string): Promise<string> {
	const env = {
		PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
		GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : devNull, GIT_TERMINAL_PROMPT: "0",
	};
	return new Promise((resolveOutput, reject) => {
		const child = execFile("git", [
			"-c", "core.hooksPath=.git/agent-no-hooks", "-c", "core.autocrlf=false", "-c", "core.longpaths=true",
			"-c", "user.name=Pi Personal Agent", "-c", "user.email=pi-agent@localhost", ...args,
		], { cwd, env, windowsHide: true, timeout: 60_000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) =>
			error ? reject(error) : resolveOutput(stdout));
		child.stdin?.end(input);
	});
}

async function copySnapshot(source: string, target: string): Promise<string[]> {
	const files: string[] = [];
	const directories = [""];
	let bytes = 0;
	while (directories.length > 0) {
		const directory = directories.pop()!;
		for (const entry of await readdir(join(source, directory), { withFileTypes: true })) {
			if (SKIP.has(entry.name) || SENSITIVE_FILE.test(entry.name)) continue;
			const path = join(directory, entry.name);
			if (entry.isDirectory()) {
				await mkdir(join(target, path));
				directories.push(path);
			} else if (entry.isFile()) {
				const info = await lstat(join(source, path));
				if (!info.isFile()) continue;
				if (files.length === 15_000 || bytes + info.size > 256 * 1024 * 1024) throw new Error("coding_snapshot_limit");
				const contents = await readFile(join(source, path));
				const text = contents.includes(0) ? undefined : contents.toString("utf8");
				if (text !== undefined && CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text))) {
					throw new Error(`coding_snapshot_secret_detected:${path}`);
				}
				bytes += contents.byteLength;
				if (files.length === 15_000 || bytes > 256 * 1024 * 1024) throw new Error("coding_snapshot_limit");
				await writeFile(join(target, path), contents);
				files.push(path.split(sep).join("/"));
			}
		}
	}
	return files;
}

async function fileInfo(path: string) {
	try {
		return await lstat(path);
	} catch (error) {
		if (error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT") return undefined;
		throw error;
	}
}

async function sourceText(path: string): Promise<string | null | undefined> {
	const info = await fileInfo(path);
	if (info === undefined) return null;
	if (!info.isFile() || info.size > MAX_SOURCE) return undefined;
	return readFile(path, "utf8");
}
