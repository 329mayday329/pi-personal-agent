// Redacts and bounds child process diagnostics before they leave the runtime.

import { createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";

export type BenchmarkProcessDiagnostics = {
	processRunId: string;
	command: string;
	args: readonly ProcessArgumentDiagnostic[];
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
export type ProcessArgumentDiagnostic =
	| { kind: "text"; name: string; source: string; value: string; redacted: boolean }
	| { kind: "sha256"; name: "systemContextSha256"; source: "runtime_system_context"; value: string };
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
const URL_SECRET_PARAMETER = /([?&](?:token|key|secret|password|api[_-]?key|authorization|access[_-]?token|refresh[_-]?token)=)[^&#\s]+/gi;
const LONG_TOKEN = /(?<![A-Za-z0-9])[A-Za-z0-9._~+-]{40,}(?![A-Za-z0-9])/g;
const SHA256 = /^[a-f0-9]{64}$/i;
const CREDENTIAL_FIELD_NAME = /^(?:authorization|bearer|cookie|set-cookie|password|secret|client[_-]?secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token)$/i;
const API_KEY_FIELD_NAME = /(?:^|[_-])api[_-]?key$/i;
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

/** Redacts CLI values and represents the omitted runtime prompt as a sourced SHA-256 field. */
export function redactProcessArguments(args: readonly string[]): ProcessArgumentDiagnostic[] {
	const redacted: ProcessArgumentDiagnostic[] = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index]!;
		if (arg === "--append-system-prompt") {
			const prompt = args[index + 1]!;
			redacted.push(textArgument("argument", arg));
			redacted.push(createProcessSha256Diagnostic(
				"systemContextSha256", "runtime_system_context", createHash("sha256").update(prompt, "utf8").digest("hex"),
			));
			index++;
			continue;
		}
		const inlineSecret = SECRET_FLAG_VALUE.exec(arg);
		if (inlineSecret !== null) {
			const name = arg.slice(0, arg.indexOf("="));
			redacted.push({ kind: "text", name, source: "pi_cli", value: `${name}=[REDACTED]`, redacted: true });
			continue;
		}
		if (SECRET_FLAG.test(arg)) {
			redacted.push(textArgument("argument", arg));
			if (index + 1 < args.length) {
				redacted.push({ kind: "text", name: arg, source: "pi_cli", value: "[REDACTED]", redacted: true });
				index++;
			}
			continue;
		}
		redacted.push(textArgument("argument", arg));
	}
	return redacted;
}

/** Creates a diagnostic hash field only for the runtime system context with a valid SHA-256 value. */
export function createProcessSha256Diagnostic(name: string, source: string, value: string): ProcessArgumentDiagnostic {
	if (name !== "systemContextSha256" || source !== "runtime_system_context" || !SHA256.test(value)) {
		throw new Error("benchmark_process_sha256_diagnostic_invalid");
	}
	return { kind: "sha256", name, source, value };
}

/** Redacts a named text field while retaining whether its value was changed. */
export function createProcessTextDiagnostic(name: string, source: string, value: string): ProcessArgumentDiagnostic {
	const sensitiveName = isCredentialFieldName(name);
	const sanitized = sensitiveName ? "[REDACTED]" : redactProcessText(value);
	return { kind: "text", name, source, value: sanitized, redacted: sanitized !== value };
}

/** Checks text arguments with the normal redactor and preserves only the explicitly sourced hash variant. */
export function processArgumentIsRedacted(argument: ProcessArgumentDiagnostic): boolean {
	switch (argument.kind) {
		case "text":
			if (isCredentialFieldName(argument.name)) {
				return argument.redacted && (argument.value === "[REDACTED]" || argument.value === `${argument.name}=[REDACTED]`);
			}
			return redactProcessText(argument.value) === argument.value;
		case "sha256":
			return argument.name === "systemContextSha256" && argument.source === "runtime_system_context" && SHA256.test(argument.value);
	}
}

function isCredentialFieldName(name: string): boolean {
	const normalizedName = name.replace(/^--?/, "");
	return CREDENTIAL_FIELD_NAME.test(normalizedName) || API_KEY_FIELD_NAME.test(normalizedName);
}

function textArgument(name: string, value: string): ProcessArgumentDiagnostic {
	return createProcessTextDiagnostic(name, "pi_cli", value);
}

/** Appends one already-sanitized child process record as a JSONL entry. */
export async function appendBenchmarkProcessDiagnostic(
	path: string,
	record: BenchmarkProcessDiagnosticRecord,
): Promise<void> {
	await appendFile(path, `${JSON.stringify(record)}\n`, "utf8");
}
