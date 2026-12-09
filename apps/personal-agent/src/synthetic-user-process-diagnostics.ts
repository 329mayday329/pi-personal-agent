// Redacts and bounds child process diagnostics before they leave the runtime.

import { createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";

export type BenchmarkProcessDiagnostics = {
	processRunId: string;
	command: string;
	args: readonly string[];
	cwd: string;
	startedAt: string;
	endedAt: string;
	durationMs: number;
	spawnError: string | null;
	processError: string | null;
	protocolError: string | null;
	modelError: string | null;
	exitCode: number | null;
	signal: NodeJS.Signals | null;
	timedOut: boolean;
	spawned: boolean;
	exitEventReceived: boolean;
	closeEventReceived: boolean;
	stdoutBytes: number;
	stderrBytes: number;
	stdoutRedacted: string;
	stderrRedacted: string;
	stdoutTruncated: boolean;
	stderrTruncated: boolean;
	provider: string;
	model: string;
	api: string;
	endpointHost: string;
	piRuntimeVersion: string;
	requestStarted: boolean | "unknown";
	requestCompleted: boolean | "unknown";
	modelReplyReceived: boolean;
	usageEventCount: number;
};
export type BenchmarkProcessDiagnosticRecord = {
	runId: string;
	stage: "memory_capture" | "claim_support_review" | "workflow";
	scenarioId: string;
	traceId?: string;
	status: "completed" | "failed";
	diagnostics: BenchmarkProcessDiagnostics;
};

const MAX_DIAGNOSTIC_BYTES = 64 * 1024;
const SECRET_ASSIGNMENT = /(?<![?&])\b((?:[A-Z0-9_]*_)?(?:api[_-]?key|apiKey|token|secret|password|access[_-]?token|refresh[_-]?token|client[_-]?secret))\b(\s*[:=]\s*)("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;}&]+)/gi;
const JSON_SECRET_FIELD = /("(?:api[_-]?key|apiKey|authorization|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|cookie)"\s*:\s*)("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^,}\s]+)/gi;
const COOKIE_HEADER = /\b(set-cookie|cookie)\s*:\s*[^\r\n]*/gi;
const AUTHORIZATION_HEADER = /\b(authorization\s*:\s*bearer\s+)[^\s,;]+/gi;
const BEARER_TOKEN = /\bbearer\s+[A-Za-z0-9._~+\/-]+=*/gi;
const URL_SECRET_PARAMETER = /([?&](?:token|key|secret|api[_-]?key|authorization|access[_-]?token|refresh[_-]?token)=)[^&#\s]+/gi;
const LONG_TOKEN = /(?<![A-Za-z0-9])[A-Za-z0-9._~+-]{40,}(?![A-Za-z0-9])/g;
const SECRET_FLAG = /^--?(?:api[_-]?key|token|secret|password|authorization|cookie)$/i;
const SECRET_FLAG_VALUE = /^--?(api[_-]?key|token|secret|password|authorization|cookie)=(.*)$/i;

/** Stores the final byte-bounded portion of one process stream. */
export class ProcessOutputTail {
	readonly #chunks: Buffer[] = [];
	#bytes = 0;
	#totalBytes = 0;
	#truncated = false;

	append(chunk: Buffer): void {
		this.#totalBytes += chunk.length;
		if (chunk.length >= MAX_DIAGNOSTIC_BYTES) {
			this.#chunks.length = 0;
			this.#chunks.push(chunk.subarray(chunk.length - MAX_DIAGNOSTIC_BYTES));
			this.#bytes = MAX_DIAGNOSTIC_BYTES;
			this.#truncated = true;
			return;
		}
		this.#chunks.push(chunk);
		this.#bytes += chunk.length;
		while (this.#bytes > MAX_DIAGNOSTIC_BYTES) {
			const first = this.#chunks[0]!;
			const excess = this.#bytes - MAX_DIAGNOSTIC_BYTES;
			if (first.length <= excess) {
				this.#chunks.shift();
				this.#bytes -= first.length;
			} else {
				this.#chunks[0] = first.subarray(excess);
				this.#bytes -= excess;
			}
			this.#truncated = true;
		}
	}

	get byteCount(): number {
		return this.#totalBytes;
	}

	get truncated(): boolean {
		return this.#truncated;
	}

	get redactedText(): string {
		return redactProcessText(Buffer.concat(this.#chunks).toString("utf8"));
	}
}

/** Removes credential-like values from text read from a child process or command line. */
export function redactProcessText(value: string): string {
	return value
		.replace(AUTHORIZATION_HEADER, "$1[REDACTED]")
		.replace(COOKIE_HEADER, "$1: [REDACTED]")
		.replace(JSON_SECRET_FIELD, '$1"[REDACTED]"')
		.replace(SECRET_ASSIGNMENT, "$1$2[REDACTED]")
		.replace(URL_SECRET_PARAMETER, "$1[REDACTED]")
		.replace(BEARER_TOKEN, "Bearer [REDACTED]")
		.replace(LONG_TOKEN, "[REDACTED_LONG_TOKEN]");
}

/** Redacts secret-valued arguments and omits prompt contents while retaining a digest. */
export function redactProcessArguments(args: readonly string[]): string[] {
	const redacted: string[] = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index]!;
		if (arg === "--append-system-prompt") {
			const prompt = args[index + 1]!;
			redacted.push(arg, `[PROMPT_OMITTED sha256=${createHash("sha256").update(prompt, "utf8").digest("hex")}]`);
			index++;
			continue;
		}
		const inlineSecret = SECRET_FLAG_VALUE.exec(arg);
		if (inlineSecret !== null) {
			redacted.push(`${arg.slice(0, arg.indexOf("=") + 1)}[REDACTED]`);
			continue;
		}
		if (SECRET_FLAG.test(arg)) {
			redacted.push(arg);
			if (index + 1 < args.length) {
				redacted.push("[REDACTED]");
				index++;
			}
			continue;
		}
		redacted.push(redactProcessText(arg));
	}
	return redacted;
}

/** Appends one already-sanitized child process record as a JSONL entry. */
export async function appendBenchmarkProcessDiagnostic(
	path: string,
	record: BenchmarkProcessDiagnosticRecord,
): Promise<void> {
	await appendFile(path, `${JSON.stringify(record)}\n`, "utf8");
}
