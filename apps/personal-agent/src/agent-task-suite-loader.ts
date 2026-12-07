// Loads a versioned repository task suite and validates its pinned source evidence.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AgentTaskPinnedProjectSnapshot } from "./agent-task-suite-runner.ts";
import { validateAgentTaskRepositorySuite, type AgentTaskRepositorySuite, type RepositorySuiteCounts } from "./agent-task-benchmark-config.ts";
import {
	loadAgentTaskSourceSnapshot,
	type AgentTaskSourceSnapshotFailureReason,
} from "./agent-task-source-snapshot.ts";

export type AgentTaskRepositorySuiteLoadResult =
	| {
		kind: "valid";
		suite: AgentTaskRepositorySuite;
		snapshots: readonly AgentTaskPinnedProjectSnapshot[];
		suiteSha256: string;
		counts: RepositorySuiteCounts;
		warnings: readonly string[];
		sources: readonly AgentTaskSourceCheck[];
	}
	| { kind: "invalid"; issues: readonly string[]; sources: readonly AgentTaskSourceCheck[] };
export type AgentTaskSourceCheck =
	| { projectId: string; status: "valid"; revision: string; fingerprint: string; trackedFiles: number }
	| {
		projectId: string;
		status: "invalid";
		reason: AgentTaskSourceSnapshotFailureReason;
		actualRevision?: string;
		actualFingerprint?: string;
	}
	| { projectId: string; status: "missing" };

/** Loads a repository benchmark suite and confirms source revisions, fingerprints, and evidence lines. */
export async function loadAgentTaskRepositorySuite(
	suitePath: string,
	sourceDirectories: ReadonlyMap<string, string>,
): Promise<AgentTaskRepositorySuiteLoadResult> {
	let source: string;
	try {
		source = await readFile(suitePath, "utf8");
	} catch {
		return { kind: "invalid", issues: ["suite_read_failed"] };
	}
	let value: unknown;
	try {
		value = JSON.parse(source);
	} catch {
		return { kind: "invalid", issues: ["suite_json_invalid"] };
	}
	const parsed = validateAgentTaskRepositorySuite(value);
	if (parsed.kind === "invalid") return { ...parsed, sources: [] };
	const issues: string[] = [];
	const sources: AgentTaskSourceCheck[] = [];
	for (const projectId of sourceDirectories.keys()) {
		if (!parsed.suite.projects.some(({ id }) => id === projectId)) issues.push(`source_project_unknown:${projectId}`);
	}
	const snapshots: AgentTaskPinnedProjectSnapshot[] = [];
	for (const project of parsed.suite.projects) {
		const directory = sourceDirectories.get(project.id);
		if (directory === undefined) {
			issues.push(`source_directory_missing:${project.id}`);
			sources.push({ projectId: project.id, status: "missing" });
			continue;
		}
		const result = loadAgentTaskSourceSnapshot(directory, project.revision, project.sourceFingerprint);
		if (result.kind === "invalid") {
			issues.push(`source_snapshot_invalid:${project.id}:${result.reason}`);
			sources.push({
				projectId: project.id,
				status: "invalid",
				reason: result.reason,
				...(result.actualRevision === undefined ? {} : { actualRevision: result.actualRevision }),
				...(result.actualFingerprint === undefined ? {} : { actualFingerprint: result.actualFingerprint }),
			});
			continue;
		}
		sources.push({
			projectId: project.id,
			status: "valid",
			revision: result.snapshot.revision,
			fingerprint: result.fingerprint,
			trackedFiles: result.trackedFileCount,
		});
		snapshots.push({ projectId: project.id, snapshot: result.snapshot });
		const sourceLines = new Map([...result.snapshot.files].map(([path, contents]) => [path, contents.split(/\r?\n/)]));
		for (const task of parsed.suite.cases.filter(({ projectId }) => projectId === project.id)) {
			for (const fact of task.expectedFacts) {
				for (const evidence of fact.evidence) {
					const lines = sourceLines.get(evidence.path);
					if (lines === undefined) {
						issues.push(`evidence_file_missing:${task.id}:${evidence.path}`);
						continue;
					}
					const line = lines[evidence.line - 1];
					if (line === undefined) issues.push(`evidence_line_missing:${task.id}:${evidence.path}:${evidence.line}`);
					else if (!line.includes(evidence.sourceText)) issues.push(`evidence_text_stale:${task.id}:${evidence.path}:${evidence.line}`);
				}
			}
		}
	}
	if (issues.length > 0) return { kind: "invalid", issues, sources };
	return {
		kind: "valid",
		suite: parsed.suite,
		snapshots,
		suiteSha256: createHash("sha256").update(source, "utf8").digest("hex"),
		counts: parsed.counts,
		warnings: parsed.warnings,
		sources,
	};
}
