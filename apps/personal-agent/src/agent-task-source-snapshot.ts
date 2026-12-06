// Captures a clean Git checkout as a read-only, fingerprinted benchmark snapshot.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { PinnedSourceSnapshot } from "./agent-task-evaluator.ts";

export type AgentTaskSourceSnapshotFailureReason =
	| "directory_unavailable"
	| "not_repository_root"
	| "git_revision_read_failed"
	| "git_status_read_failed"
	| "git_index_read_failed"
	| "repository_root_mismatch"
	| "revision_mismatch"
	| "working_tree_dirty"
	| "unsupported_repository_entry"
	| "fingerprint_mismatch"
	| "snapshot_read_failed";

export type AgentTaskSourceSnapshotResult =
	| { kind: "valid"; snapshot: PinnedSourceSnapshot; fingerprint: string; trackedFileCount: number }
	| {
		kind: "invalid";
		reason: AgentTaskSourceSnapshotFailureReason;
		actualRevision?: string;
		actualFingerprint?: string;
	};

const MAX_GIT_OUTPUT = 128 * 1024 * 1024;

/** Reads all tracked text files from a clean checkout and verifies its pinned revision and SHA-256 fingerprint. */
export function loadAgentTaskSourceSnapshot(
	directory: string,
	expectedRevision: string,
	expectedFingerprint: string,
): AgentTaskSourceSnapshotResult {
	let root: string;
	try {
		root = realpathSync(directory);
		if (!statSync(root).isDirectory()) return { kind: "invalid", reason: "directory_unavailable" };
	} catch {
		return { kind: "invalid", reason: "directory_unavailable" };
	}

	let repositoryPrefix: string;
	try {
		repositoryPrefix = git(root, ["rev-parse", "--show-prefix"]).trim();
	} catch {
		return { kind: "invalid", reason: "not_repository_root" };
	}
	if (repositoryPrefix !== "") {
		return { kind: "invalid", reason: "repository_root_mismatch" };
	}
	let actualRevision: string;
	try {
		actualRevision = git(root, ["rev-parse", "--verify", "HEAD"]).trim().toLowerCase();
	} catch {
		return { kind: "invalid", reason: "git_revision_read_failed" };
	}
	let status: string;
	try {
		status = git(root, ["status", "--porcelain=v1", "--untracked-files=all"]);
	} catch {
		return { kind: "invalid", reason: "git_status_read_failed", actualRevision };
	}
	if (actualRevision !== expectedRevision.toLowerCase()) {
		return { kind: "invalid", reason: "revision_mismatch", actualRevision };
	}
	if (status !== "") return { kind: "invalid", reason: "working_tree_dirty", actualRevision };
	let trackedEntries: string[];
	try {
		trackedEntries = git(root, ["ls-files", "--stage", "-z"]).split("\0").filter((entry) => entry !== "");
	} catch {
		return { kind: "invalid", reason: "git_index_read_failed", actualRevision };
	}
	trackedEntries.sort((left, right) => {
		const leftPath = left.slice(left.indexOf("\t") + 1);
		const rightPath = right.slice(right.indexOf("\t") + 1);
		return leftPath < rightPath ? -1 : leftPath > rightPath ? 1 : 0;
	});

	const hash = createHash("sha256");
	const files = new Map<string, string>();
	for (const entry of trackedEntries) {
		const separatorIndex = entry.indexOf("\t");
		const metadata = separatorIndex === -1 ? "" : entry.slice(0, separatorIndex);
		const gitPath = separatorIndex === -1 ? "" : entry.slice(separatorIndex + 1);
		const mode = metadata.split(" ", 1)[0];
		if ((mode !== "100644" && mode !== "100755") || !safeGitPath(gitPath)) {
			return { kind: "invalid", reason: "unsupported_repository_entry", actualRevision };
		}
		const absolutePath = resolve(root, ...gitPath.split("/"));
		const relativePath = relative(root, absolutePath);
		if (relativePath === "" || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
			return { kind: "invalid", reason: "unsupported_repository_entry", actualRevision };
		}
		try {
			if (!lstatSync(absolutePath).isFile() || realpathSync(absolutePath) !== absolutePath) {
				return { kind: "invalid", reason: "unsupported_repository_entry", actualRevision };
			}
			const contents = readFileSync(absolutePath);
			hash.update(`${gitPath.length}:${gitPath}${contents.byteLength}:`);
			hash.update(contents);
			const decoded = decodeText(contents);
			if (decoded !== undefined) files.set(gitPath, decoded);
		} catch {
			return { kind: "invalid", reason: "snapshot_read_failed", actualRevision };
		}
	}
	const actualFingerprint = hash.digest("hex");
	if (actualFingerprint !== expectedFingerprint.toLowerCase()) {
		return { kind: "invalid", reason: "fingerprint_mismatch", actualRevision, actualFingerprint };
	}
	return {
		kind: "valid",
		snapshot: { revision: actualRevision, files },
		fingerprint: actualFingerprint,
		trackedFileCount: trackedEntries.length,
	};
}

function git(directory: string, args: readonly string[]): string {
	// Keep global ignore rules and autocrlf settings from changing this read-only snapshot check.
	return execFileSync("git", ["-c", "core.excludesfile=", "-c", "core.autocrlf=false", "-C", directory, ...args], {
		encoding: "utf8", maxBuffer: MAX_GIT_OUTPUT,
	});
}

function safeGitPath(value: string): boolean {
	return value !== "" && !value.includes("\\") && !value.startsWith("/") &&
		!value.split("/").some((part) => part === "" || part === "." || part === "..");
}

function decodeText(contents: Buffer): string | undefined {
	if (contents.includes(0)) return undefined;
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(contents);
	} catch {
		return undefined;
	}
}
