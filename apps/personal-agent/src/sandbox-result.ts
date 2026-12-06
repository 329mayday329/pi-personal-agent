// Collects bounded, redacted observations from Maven test execution.

import { redactCredentialText } from "./sandbox-policy.ts";
import type { MavenSelection } from "./coding-tests.ts";

const MAX_OBSERVATION_BYTES = 16 * 1024;
const ANSI_CONTROL = /\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g;
const SUREFIRE_RESULT = /Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+), Time elapsed: .* -- in ([\w.$]+)/g;

export type MavenTestCounts = { count: number; testsRun: number; failures: number; errors: number; skipped: number };
export type SandboxOutput = { stdout: string; stderr: string; stdoutTruncated: boolean; stderrTruncated: boolean };
export type SandboxResourceUsage = { cpuUsageMicros: number | null; memoryPeakBytes: number | null; oomKillCount: number | null };
export type SandboxRunContext = {
	sandboxId: string;
	attemptId: string;
	testId: string;
	runId?: string;
	workspaceId: string;
	baselineCommit: string;
	workspaceDigest: string;
	approvedDigest: string;
};
export type SandboxExecution = SandboxRunContext & {
	imageDigest: string;
	policyVersion: string;
	commandProfile: "java-maven-test";
	exitCode: number | null;
	elapsedMs: number;
	timedOut: boolean;
	oomKilled: boolean | null;
	resourceUsage: SandboxResourceUsage;
	counts: MavenTestCounts;
	stdout: string;
	stderr: string;
	stdoutTruncated: boolean;
	stderrTruncated: boolean;
	artifactReferences: string[];
	artifactCollectionWarning: string | null;
	cleanupStatus: "succeeded" | "failed";
	cleanupErrors: ("container_cleanup" | "cache_snapshot_cleanup")[];
};
export type SandboxExecutionSummary = Omit<SandboxExecution, "stdout" | "stderr" | "stdoutTruncated" | "stderrTruncated">;

/** Copies sandbox evidence while excluding raw process output. */
export function sandboxExecutionSummary(execution: SandboxExecution): SandboxExecutionSummary {
	return {
		sandboxId: execution.sandboxId,
		attemptId: execution.attemptId,
		testId: execution.testId,
		...(execution.runId === undefined ? {} : { runId: execution.runId }),
		workspaceId: execution.workspaceId,
		baselineCommit: execution.baselineCommit,
		workspaceDigest: execution.workspaceDigest,
		approvedDigest: execution.approvedDigest,
		imageDigest: execution.imageDigest,
		policyVersion: execution.policyVersion,
		commandProfile: execution.commandProfile,
		exitCode: execution.exitCode,
		elapsedMs: execution.elapsedMs,
		timedOut: execution.timedOut,
		oomKilled: execution.oomKilled,
		resourceUsage: { ...execution.resourceUsage },
		counts: { ...execution.counts },
		artifactReferences: [...execution.artifactReferences],
		artifactCollectionWarning: execution.artifactCollectionWarning,
		cleanupStatus: execution.cleanupStatus,
		cleanupErrors: [...execution.cleanupErrors],
	};
}

/** Validates persisted sandbox evidence and copies only its allowlisted fields. */
export function sandboxExecutionSummaryOf(value: unknown): SandboxExecutionSummary | undefined {
	if (value === null || typeof value !== "object") return undefined;
	const execution = value as Record<string, unknown>;
	const resourceUsage = execution.resourceUsage;
	const counts = execution.counts;
	if (resourceUsage === null || typeof resourceUsage !== "object" || counts === null || typeof counts !== "object") return undefined;
	const usage = resourceUsage as Record<string, unknown>;
	const testCounts = counts as Record<string, unknown>;
	const warning = execution.artifactCollectionWarning;
	if (
		!boundedText(execution.sandboxId, 256) || !boundedText(execution.attemptId, 256) ||
		!boundedText(execution.testId, 256) || !boundedText(execution.workspaceId, 256) ||
		!boundedText(execution.baselineCommit, 256) || !sha256Digest(execution.workspaceDigest) ||
		!sha256Digest(execution.approvedDigest) || !boundedText(execution.imageDigest, 512) ||
		!boundedText(execution.policyVersion, 128) || execution.commandProfile !== "java-maven-test" ||
		(execution.runId !== undefined && !boundedText(execution.runId, 256)) ||
		(execution.exitCode !== null && !safeInteger(execution.exitCode)) || !nonNegativeSafeInteger(execution.elapsedMs) ||
		typeof execution.timedOut !== "boolean" || (execution.oomKilled !== null && typeof execution.oomKilled !== "boolean") ||
		!nullableNonNegativeSafeInteger(usage.cpuUsageMicros) || !nullableNonNegativeSafeInteger(usage.memoryPeakBytes) ||
		!nullableNonNegativeSafeInteger(usage.oomKillCount) ||
		!nonNegativeSafeInteger(testCounts.count) || !nonNegativeSafeInteger(testCounts.testsRun) ||
		!nonNegativeSafeInteger(testCounts.failures) || !nonNegativeSafeInteger(testCounts.errors) ||
		!nonNegativeSafeInteger(testCounts.skipped) || !Array.isArray(execution.artifactReferences) || execution.artifactReferences.length > 20 ||
		!execution.artifactReferences.every((reference: unknown) => typeof reference === "string" &&
			reference.length <= 256 && /^[A-Za-z0-9-]{1,80}\/[a-f0-9]{64}-report-\d+\.xml$/.test(reference)) ||
		!artifactWarning(warning) ||
		(execution.cleanupStatus !== "succeeded" && execution.cleanupStatus !== "failed") ||
		!Array.isArray(execution.cleanupErrors) || execution.cleanupErrors.length > 2 || !execution.cleanupErrors.every((error: unknown) =>
		error === "container_cleanup" || error === "cache_snapshot_cleanup")
	) return undefined;
	return {
		sandboxId: execution.sandboxId,
		attemptId: execution.attemptId,
		testId: execution.testId,
		...(execution.runId === undefined ? {} : { runId: execution.runId }),
		workspaceId: execution.workspaceId,
		baselineCommit: execution.baselineCommit,
		workspaceDigest: execution.workspaceDigest,
		approvedDigest: execution.approvedDigest,
		imageDigest: execution.imageDigest,
		policyVersion: execution.policyVersion,
		commandProfile: "java-maven-test",
		exitCode: execution.exitCode,
		elapsedMs: execution.elapsedMs,
		timedOut: execution.timedOut,
		oomKilled: execution.oomKilled,
		resourceUsage: {
			cpuUsageMicros: usage.cpuUsageMicros,
			memoryPeakBytes: usage.memoryPeakBytes,
			oomKillCount: usage.oomKillCount,
		},
		counts: {
			count: testCounts.count,
			testsRun: testCounts.testsRun,
			failures: testCounts.failures,
			errors: testCounts.errors,
			skipped: testCounts.skipped,
		},
		artifactReferences: [...execution.artifactReferences],
		artifactCollectionWarning: warning,
		cleanupStatus: execution.cleanupStatus,
		cleanupErrors: [...execution.cleanupErrors],
	};
}

function safeInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value);
}

function boundedText(value: unknown, limit: number): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= limit;
}

function sha256Digest(value: unknown): value is string {
	return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function artifactWarning(value: unknown): value is SandboxExecution["artifactCollectionWarning"] {
	return value === null || value === "report_discovery_failed" || value === "report_path_rejected" ||
		value === "report_limit_exceeded" || value === "report_read_failed" || value === "report_size_limit_exceeded" ||
		value === "report_collection_failed";
}

function nonNegativeSafeInteger(value: unknown): value is number {
	return safeInteger(value) && value >= 0;
}

function nullableNonNegativeSafeInteger(value: unknown): value is number | null {
	return value === null || nonNegativeSafeInteger(value);
}

/** Sanitizes and limits the observations saved with a coding test receipt. */
export function collectSandboxOutput(stdout: string, stderr: string, stdoutTruncated: boolean, stderrTruncated: boolean): SandboxOutput {
	const safeStdout = outputExcerpt(stdout, stdoutTruncated);
	const safeStderr = outputExcerpt(stderr, stderrTruncated);
	return {
		stdout: safeStdout.text,
		stderr: safeStderr.text,
		stdoutTruncated: safeStdout.truncated,
		stderrTruncated: safeStderr.truncated,
	};
}

/** Extracts counts for the selected test class from Maven Surefire summary lines. */
export function collectMavenTestCounts(stdout: string, selection: MavenSelection): MavenTestCounts {
	const selected = selection.test.split("#", 1)[0]!;
	const counts: MavenTestCounts = { count: 0, testsRun: 0, failures: 0, errors: 0, skipped: 0 };
	for (const match of stdout.matchAll(SUREFIRE_RESULT)) {
		if (selected.includes(".") ? match[5] !== selected : match[5]?.split(".").at(-1) !== selected) continue;
		const testsRun = Number(match[1]);
		const failures = Number(match[2]);
		const errors = Number(match[3]);
		const skipped = Number(match[4]);
		counts.testsRun += testsRun;
		counts.failures += failures;
		counts.errors += errors;
		counts.skipped += skipped;
		counts.count += testsRun - skipped;
	}
	return counts;
}

/** Parses bounded cgroup-v2 counters returned by the fixed sandbox probe. */
export function parseSandboxResourceUsage(output: string): SandboxResourceUsage {
	let section: "cpu" | "memory" | "events" | undefined;
	let cpuUsageMicros: number | null = null;
	let memoryPeakBytes: number | null = null;
	let oomKillCount: number | null = null;
	for (const line of output.split(/\r?\n/)) {
		switch (line) {
			case "cpu.stat": section = "cpu"; continue;
			case "memory.peak": section = "memory"; continue;
			case "memory.events": section = "events"; continue;
		}
		if (section === "cpu" && line.startsWith("usage_usec ")) cpuUsageMicros = nonNegativeInteger(line.slice(11));
		if (section === "memory" && line !== "") memoryPeakBytes = nonNegativeInteger(line);
		if (section === "events" && line.startsWith("oom_kill ")) oomKillCount = nonNegativeInteger(line.slice(9));
	}
	return { cpuUsageMicros, memoryPeakBytes, oomKillCount };
}

/** Computes per-run deltas while preserving the container's memory high-water mark. */
export function sandboxResourceUsageSince(
	before: SandboxResourceUsage | undefined, after: SandboxResourceUsage | undefined,
): SandboxResourceUsage {
	return {
		cpuUsageMicros: counterDelta(before?.cpuUsageMicros, after?.cpuUsageMicros),
		memoryPeakBytes: after?.memoryPeakBytes ?? null,
		oomKillCount: counterDelta(before?.oomKillCount, after?.oomKillCount),
	};
}

function outputExcerpt(output: string, sourceTruncated: boolean): { text: string; truncated: boolean } {
	const redacted = redactCredentialText(output.replace(ANSI_CONTROL, ""));
	const bytes = Buffer.from(redacted);
	const excerpt = bytes.subarray(0, MAX_OBSERVATION_BYTES).toString("utf8");
	return {
		text: Buffer.byteLength(excerpt) > MAX_OBSERVATION_BYTES ? excerpt.slice(0, -1) : excerpt,
		truncated: sourceTruncated || bytes.byteLength > MAX_OBSERVATION_BYTES,
	};
}

function nonNegativeInteger(value: string): number | null {
	if (!/^\d+$/.test(value)) return null;
	const number = Number(value);
	return Number.isSafeInteger(number) ? number : null;
}

function counterDelta(before: number | null | undefined, after: number | null | undefined): number | null {
	if (after === null || after === undefined) return null;
	if (before === null || before === undefined) return after;
	return after >= before ? after - before : null;
}
