// Reads explicitly selected Java files under the operator's configured repository.

import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { buffer } from "node:stream/consumers";

export const MAX_JAVA_SOURCES = 8;
const MAX_FILE_BYTES = 32 * 1024;

type JavaSource = { path: string; content: string };
export type JavaSources =
	| { kind: "read"; files: JavaSource[] }
	| { kind: "invalid_source" }
	| { kind: "source_unavailable" }
	| { kind: "source_too_large" };

export class ToolRouter {
	readonly #root: string;

	constructor(canonicalRoot: string) {
		this.#root = canonicalRoot;
	}

	async readJavaSources(paths: readonly string[]): Promise<JavaSources> {
		const files: JavaSource[] = [];
		for (const path of paths) {
			const requested = resolve(this.#root, path);
			if (isAbsolute(path) || extname(path) !== ".java" || !within(this.#root, requested)) {
				return { kind: "invalid_source" };
			}
			try {
				const canonical = await realpath(requested);
				if (!within(this.#root, canonical) || extname(canonical) !== ".java") return { kind: "invalid_source" };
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

function within(root: string, target: string): boolean {
	const path = relative(root, target);
	return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
