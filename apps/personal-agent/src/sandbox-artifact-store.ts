// Stores bounded test reports collected from a disposable sandbox.

import { createHash } from "node:crypto";
import { lstat, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { redactCredentialText } from "./sandbox-policy.ts";

const MAX_ARTIFACT_FILES = 20;
export const MAX_SANDBOX_ARTIFACT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;

/** Persists bounded, redacted Surefire reports under attempt-scoped references. */
export class SandboxArtifactStore {
	readonly #root: string;

	constructor(root: string) {
		this.#root = resolve(root);
	}

	async save(attemptId: string, inputs: { name: string; content: string }[]): Promise<string[]> {
		if (!/^[A-Za-z0-9-]{1,80}$/.test(attemptId)) throw new Error("coding_sandbox_artifact_invalid_attempt");
		if (inputs.length > MAX_ARTIFACT_FILES) throw new Error("coding_sandbox_artifact_file_limit");
		if (inputs.length === 0) return [];
		let totalBytes = 0;
		const reports: { name: string; content: string; digest: string }[] = [];
		for (const input of inputs) {
			if (!/^report-\d+\.xml$/.test(input.name)) {
				throw new Error("coding_sandbox_artifact_path_rejected");
			}
			const inputBytes = Buffer.byteLength(input.content);
			if (inputBytes > MAX_SANDBOX_ARTIFACT_FILE_BYTES || totalBytes + inputBytes > MAX_ARTIFACT_BYTES) {
				throw new Error("coding_sandbox_artifact_size_limit");
			}
			if (input.content.includes("\0")) throw new Error("coding_sandbox_artifact_binary_rejected");
			totalBytes += inputBytes;
			const sanitized = redactCredentialText(input.content);
			reports.push({
				name: input.name,
				content: sanitized,
				digest: createHash("sha256").update(sanitized).digest("hex"),
			});
		}
		await mkdir(this.#root, { recursive: true, mode: 0o700 });
		const rootInfo = await lstat(this.#root);
		if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error("coding_sandbox_artifact_invalid_root");
		const attemptRoot = join(this.#root, attemptId);
		await mkdir(attemptRoot, { mode: 0o700 });
		const attemptInfo = await lstat(attemptRoot);
		if (!attemptInfo.isDirectory() || attemptInfo.isSymbolicLink()) throw new Error("coding_sandbox_artifact_invalid_attempt_root");
		const references: string[] = [];
		try {
			for (const report of reports) {
				const storedName = `${report.digest}-${report.name}`;
				await writeFile(join(attemptRoot, storedName), report.content, { flag: "wx", mode: 0o600 });
				references.push(`${attemptId}/${storedName}`);
			}
		} catch (error) {
			await rm(attemptRoot, { recursive: true, force: true });
			throw error;
		}
		return references;
	}
}
