// Routes bounded read-only source searches within a configured repository.

import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { buffer } from "node:stream/consumers";
import { promisify } from "node:util";
import type { RepoSnapshot } from "./run-trace.ts";
import {
	JAVA_READ, JAVA_SEARCH, REPO_LIST, REPO_READ, REPO_SEARCH, type ToolOutput, type TurnTools, toolError,
} from "./runtime-tools.ts";

export const MAX_JAVA_SOURCES = 8;
const MAX_FILE_BYTES = 32 * 1024;
const MAX_SEARCH_ENTRIES = 5000;
const MAX_SEARCH_MATCHES = 30;
const MAX_LIST_ENTRIES = 100;
const git = promisify(execFile);
const REPO_SOURCE_EXTENSIONS = new Set([".java", ".kt", ".py", ".ts", ".tsx", ".js", ".mjs", ".jsx", ".go", ".rs", ".cs", ".c", ".cpp", ".h", ".md"]);
type SourceScope = "java" | "repository";

export type JavaSource = { path: string; content: string };
export type JavaSources =
	| { kind: "read"; files: JavaSource[] }
	| { kind: "invalid_source" }
	| { kind: "source_unavailable" }
	| { kind: "source_too_large" };

export class ToolRouter {
	readonly names = [JAVA_SEARCH, JAVA_READ];
	readonly #root: string;

	constructor(canonicalRoot: string) {
		this.#root = canonicalRoot;
	}

	async snapshot(): Promise<RepoSnapshot | null> {
		const options = { cwd: this.#root, timeout: 3_000, windowsHide: true };
		try {
			const { stdout } = await git("git", ["rev-parse", "--verify", "HEAD"], options);
			const { stdout: status } = await git("git", ["status", "--porcelain", "--", "."], options);
			return { revision: stdout.trim(), clean: status.length === 0 };
		} catch {
			// Java files can be analyzed from directories without an available Git revision.
			return null;
		}
	}

	async filesAtRevision(revision: string, paths: readonly string[]): Promise<JavaSource[]> {
		const options = { cwd: this.#root, timeout: 3_000, windowsHide: true, maxBuffer: MAX_FILE_BYTES };
		const { stdout: prefix } = await git("git", ["rev-parse", "--show-prefix"], options);
		const verified = await git("git", ["rev-parse", "--verify", `${revision}^{commit}`], options);
		if (verified.stdout.trim() !== revision) throw new Error("evaluation_revision_not_commit");
		const files: JavaSource[] = [];
		for (const path of paths) {
			const { stdout: content } = await git("git", ["show", `${revision}:${prefix.replace(/\r?\n$/, "")}${path}`], options);
			files.push({ path, content });
		}
		return files;
	}

	async invoke(name: string, args: unknown): Promise<ToolOutput> {
		return this.#invoke(name, args, "java");
	}

	repositoryTools(): TurnTools {
		return { names: [REPO_LIST, REPO_SEARCH, REPO_READ], invoke: (name, args) => this.#invoke(name, args, "repository") };
	}

	async #invoke(name: string, args: unknown, scope: SourceScope): Promise<ToolOutput> {
		if (args === null || typeof args !== "object") return toolError("无效的工具参数。");
		switch (name) {
			case REPO_LIST: {
				const path = "path" in args ? args.path : ".";
				if (typeof path !== "string" || path.length > 512) return toolError("目录路径必须是仓库内的相对路径。");
				return this.#list(path);
			}
			case scope === "java" ? JAVA_SEARCH : REPO_SEARCH: {
				if (!("query" in args) || typeof args.query !== "string" || !args.query.trim() || args.query.length > 120) {
					return toolError("搜索内容必须是 1 至 120 个字符。");
				}
				return this.#search(args.query, scope);
			}
			case scope === "java" ? JAVA_READ : REPO_READ: {
				if (
					!("path" in args) || typeof args.path !== "string" ||
					!("startLine" in args) || typeof args.startLine !== "number" || !Number.isSafeInteger(args.startLine) ||
					!("endLine" in args) || typeof args.endLine !== "number" || !Number.isSafeInteger(args.endLine) ||
					args.startLine < 1 || args.endLine < args.startLine || args.endLine - args.startLine >= 150
				) return toolError("请提供源码相对路径及不超过 150 行的有效范围。");
				const source = await this.#readSources([args.path], scope);
				if (source.kind !== "read") return toolError(source.kind);
				const { path, content } = source.files[0];
				const start = args.startLine;
				const lines = content.split(/\r?\n/).slice(start - 1, args.endLine);
				return { text: [path, ...lines.map((line, index) => `${start + index}: ${line}`)].join("\n") };
			}
			default:
				return toolError("此任务未授权该工具。");
		}
	}

	async #search(query: string, scope: SourceScope): Promise<ToolOutput> {
		const pending = [this.#root];
		const matches: string[] = [];
		let scanned = 0;
		while (pending.length > 0) {
			const directory = pending.pop()!;
			const canonical = await realpath(directory);
			if (canonical !== this.#root && !within(this.#root, canonical)) continue;
			for (const entry of await readdir(canonical, { withFileTypes: true })) {
				if (++scanned > MAX_SEARCH_ENTRIES) return { text: [...matches, "达到搜索范围上限。"].join("\n") };
				const path = resolve(canonical, entry.name);
				if (entry.isDirectory()) {
					if (!entry.name.startsWith(".") && entry.name !== "node_modules") pending.push(path);
				} else if (entry.isFile() && acceptsSource(relative(this.#root, path), scope)) {
					const source = await this.#readSources([relative(this.#root, path)], scope);
					if (source.kind !== "read") continue;
					const [{ content, path: sourcePath }] = source.files;
					for (const [index, line] of content.split(/\r?\n/).entries()) {
						if (!line.includes(query)) continue;
						matches.push(`${sourcePath}:${index + 1}: ${line.trim().slice(0, 240)}`);
						if (matches.length === MAX_SEARCH_MATCHES) return { text: [...matches, "达到匹配数量上限。"].join("\n") };
					}
				}
			}
		}
		return { text: matches.length === 0 ? "未找到匹配的源码。" : matches.join("\n") };
	}

	async #list(path: string): Promise<ToolOutput> {
		const requested = resolve(this.#root, path);
		if (isAbsolute(path) || (requested !== this.#root && !within(this.#root, requested))) {
			return toolError("目录路径必须位于授权仓库内。");
		}
		try {
			const canonical = await realpath(requested);
			if (canonical !== this.#root && !within(this.#root, canonical)) return toolError("目录路径必须位于授权仓库内。");
			if (!(await stat(canonical)).isDirectory()) return toolError("指定路径不是目录。");
			const entries: string[] = [];
			let truncated = false;
			for (const entry of await readdir(canonical, { withFileTypes: true })) {
				if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
				const entryPath = resolve(canonical, entry.name);
				const isSource = entry.isFile() && acceptsSource(relative(this.#root, entryPath), "repository");
				if (!entry.isDirectory() && !isSource) continue;
				if (entries.length === MAX_LIST_ENTRIES) {
					truncated = true;
					break;
				}
				entries.push(`${entry.isDirectory() ? "[目录]" : "[文件]"} ${entry.name}`);
			}
			const directory = relative(this.#root, canonical).split(sep).join("/") || ".";
			const lines = entries.toSorted((left, right) => left.localeCompare(right));
			if (truncated) lines.push(`目录内容超过 ${MAX_LIST_ENTRIES} 项，仅显示前 ${MAX_LIST_ENTRIES} 项。`);
			return { text: [`目录：${directory}`, ...lines].join("\n") };
		} catch {
			return toolError("目录不可用。");
		}
	}

	async readJavaSources(paths: readonly string[]): Promise<JavaSources> {
		return this.#readSources(paths, "java");
	}

	async readRepositorySources(paths: readonly string[]): Promise<JavaSources> {
		return this.#readSources(paths, "repository");
	}

	async #readSources(paths: readonly string[], scope: SourceScope): Promise<JavaSources> {
		const files: JavaSource[] = [];
		for (const path of paths) {
			const requested = resolve(this.#root, path);
			if (isAbsolute(path) || !within(this.#root, requested) || !acceptsSource(relative(this.#root, requested), scope)) {
				return { kind: "invalid_source" };
			}
			try {
				const canonical = await realpath(requested);
				if (!within(this.#root, canonical) || !acceptsSource(relative(this.#root, canonical), scope)) return { kind: "invalid_source" };
				const info = await stat(canonical);
				if (!info.isFile()) return { kind: "source_unavailable" };
				if (info.size > MAX_FILE_BYTES) return { kind: "source_too_large" };
				const bytes = await buffer(createReadStream(canonical, { end: MAX_FILE_BYTES }));
				if (bytes.length > MAX_FILE_BYTES) return { kind: "source_too_large" };
				files.push({ path: relative(this.#root, canonical).split(sep).join("/"), content: bytes.toString("utf8") });
			} catch {
				return { kind: "source_unavailable" };
			}
		}
		return { kind: "read", files };
	}
}

export function repositoryFor(
	fallback: ToolRouter | undefined, projects: ReadonlyMap<string, ToolRouter>, projectId: string | undefined,
): ToolRouter | undefined {
	return projectId === undefined || projects.size === 0 ? fallback : projects.get(projectId);
}

function acceptsSource(path: string, scope: SourceScope): boolean {
	const extension = extname(path);
	return scope === "java" ? extension === ".java" : REPO_SOURCE_EXTENSIONS.has(extension.toLowerCase()) &&
		path.split(sep).every((segment) => !segment.startsWith(".") && segment !== "node_modules");
}

function within(root: string, target: string): boolean {
	const path = relative(root, target);
	return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
