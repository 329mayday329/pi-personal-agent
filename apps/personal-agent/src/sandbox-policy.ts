// Defines the fixed Docker policy and Maven command for approved Java tests.

import type { MavenSelection } from "./coding-tests.ts";

const PINNED_IMAGE = /^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/;
const SENSITIVE_FILE = /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|settings(?:-security)?\.xml)$|\.(?:pem|key|p12|jks)$/i;
const CREDENTIAL_PATTERN_SOURCES = [
	"-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----",
	"\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b",
	"\\bgh[pousr]_[A-Za-z0-9]{30,}\\b",
	"\\bgithub_pat_[A-Za-z0-9_]{30,}\\b",
	"\\bxox[baprs]-[A-Za-z0-9-]{10,}\\b",
	"\\bnpm_[A-Za-z0-9]{36}\\b",
	"\\bsk-(?:ant-)?[A-Za-z0-9_-]{30,}\\b",
] as const;
const CREDENTIAL_PATTERNS = CREDENTIAL_PATTERN_SOURCES.map((source) => new RegExp(source));
const CREDENTIAL_REDACTIONS = CREDENTIAL_PATTERN_SOURCES.map((source) => new RegExp(source, "g"));
export const JAVA_TEST_POLICY_VERSION = "java-maven-v1";

/** Matches credential file names excluded from source and cache snapshots. */
export function isSensitiveFileName(name: string): boolean {
	return SENSITIVE_FILE.test(name);
}

/** Detects high-confidence credentials in text buffers at snapshot boundaries. */
export function containsCredentialText(contents: Buffer): boolean {
	const text = contents.includes(0) ? undefined : contents.toString("utf8");
	return text !== undefined && CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text));
}

/** Redacts high-confidence credentials before sandbox output reaches an Agent or receipt. */
export function redactCredentialText(text: string): string {
	let redacted = text;
	for (const pattern of CREDENTIAL_REDACTIONS) redacted = redacted.replace(pattern, "[REDACTED]");
	return redacted;
}

/** Rejects Java test images that are not pinned to a content digest. */
export function assertPinnedSandboxImage(image: string): void {
	if (!PINNED_IMAGE.test(image)) throw new Error("coding_sandbox_image_must_use_sha256_digest");
}

/** Returns the fixed Docker create arguments for a disposable Maven test container. */
export function javaTestContainerArgs(image: string, containerName: string, label: string): string[] {
	return [
		"create", "--pull=never", "--init", "--name", containerName, "--label", label,
		"--network=none", "--read-only", "--cap-drop=ALL",
		"--security-opt=no-new-privileges=true", "--pids-limit=128", "--memory=2g", "--memory-swap=2g", "--cpus=2",
		"--tmpfs", "/workspace:rw,nosuid,nodev,size=2g,mode=1777",
		"--tmpfs", "/maven-cache:rw,nosuid,nodev,size=1g,mode=1777",
		"--tmpfs", "/tmp:rw,nosuid,nodev,size=512m,mode=1777",
		"--workdir=/workspace", "--env", "CI=true", "--env", "HOME=/tmp", "--env", "MAVEN_CONFIG=/tmp/.m2", "--env", "TZ=UTC",
		"--entrypoint=/bin/sh", image, "-c", "while :; do sleep 3600; done",
	];
}

/** Returns the only Maven command the sandbox runtime may execute. */
export function javaTestCommand(selection: MavenSelection): string[] {
	return [
		"mvn", "-B", "-o", "-ntp", "-Dstyle.color=never", "-Duser.home=/tmp", "-Dmaven.repo.local=/maven-cache",
		"-pl", `:${selection.module}`, "-am", `-Dtest=${selection.test}`, "-Dsurefire.failIfNoSpecifiedTests=false", "test",
	];
}
