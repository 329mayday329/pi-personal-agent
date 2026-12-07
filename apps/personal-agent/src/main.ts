// Starts the single-process Personal Agent gateway on loopback.

import { once } from "node:events";
import { mkdir, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { CodingTests } from "./coding-tests.ts";
import { CodingWorkspaces } from "./coding-workspace.ts";
import { EventInbox } from "./event-inbox.ts";
import { EvolutionEngine } from "./evolution-engine.ts";
import { createGateway } from "./gateway.ts";
import { JavaContextEvolution } from "./java-context-evolution.ts";
import { MemoryCapture } from "./memory-capture.ts";
import { MemoryEngine } from "./memory-engine.ts";
import { createPiDelegateRuntime, createPiEvaluationRuntime, createPiPrompt, createPiRuntime } from "./pi-runtime.ts";
import { createOutlookCalendarWriter } from "./outlook-calendar.ts";
import { PolicyEvolution } from "./policy-evolution.ts";
import { Scheduler } from "./scheduler.ts";
import { DailyIntelligence } from "./daily-intelligence.ts";
import { DailyIntelligenceStore } from "./daily-intelligence-store.ts";
import { createGitHubSource } from "./github-intelligence.ts";
import { BilibiliBrowser } from "./bilibili-browser.ts";
import { createBilibiliSource } from "./bilibili-intelligence.ts";
import { SessionManager } from "./session-manager.ts";
import { repositoryFor, ToolRouter } from "./tool-router.ts";
import { TrajectoryStore } from "./trajectory-store.ts";
import { createRecruitingEmailClassifier } from "./recruiting-email.ts";
import { startQqMailWatcher } from "./qq-mail-watcher.ts";
import { startWorker } from "./worker.ts";
import { createWorkflow } from "./workflow-manager.ts";
import { dockerCommand, DockerSandboxRuntime } from "./sandbox-runtime.ts";
import { SandboxExecutionStore } from "./sandbox-execution-store.ts";
import { SandboxArtifactStore } from "./sandbox-artifact-store.ts";

const { values } = parseArgs({
	options: {
		"pi-entry": { type: "string" },
		"data-dir": { type: "string", default: ".artifacts/personal-agent" },
		port: { type: "string", default: "8795" },
		repository: { type: "string" },
		"project-repository": { type: "string", multiple: true, default: [] },
		"coding-repository": { type: "string", multiple: true, default: [] },
		"coding-maven-cache": { type: "string" },
		"coding-sandbox-image": { type: "string" },
	},
});

const token = process.env.PERSONAL_AGENT_TOKEN;
const port = Number(values.port);
if (!token || token.length < 32 || !values["pi-entry"] || !/^\d{1,5}$/.test(values.port) || port > 65_535) {
	throw new Error(
		"Set PERSONAL_AGENT_TOKEN (at least 32 characters) and pass --pi-entry <path> [--data-dir <path>] [--port <0–65535>].",
	);
}

const qqAddress = process.env.QQ_MAIL_ADDRESS;
const qqAppPassword = process.env.QQ_MAIL_APP_PASSWORD;
const outlookClientId = process.env.OUTLOOK_CLIENT_ID;
if ((qqAddress !== undefined || qqAppPassword !== undefined) &&
	(qqAddress === undefined || qqAppPassword === undefined || outlookClientId === undefined)) {
	throw new Error("Set QQ_MAIL_ADDRESS, QQ_MAIL_APP_PASSWORD, and OUTLOOK_CLIENT_ID together to enable recruiting mail automation.");
}
const calendar = outlookClientId === undefined
	? undefined
	: await createOutlookCalendarWriter(outlookClientId, process.env.OUTLOOK_TENANT_ID ?? "common");

const dataDir = resolve(values["data-dir"]);
const piEntry = resolve(values["pi-entry"]);
const sessionDir = join(dataDir, "pi-sessions");
const toolRouter = values.repository === undefined ? undefined : await openRepository(values.repository);
const projectRepositories = new Map<string, ToolRouter>();
const writableRepositories = new Map<string, string>();
for (const mapping of values["project-repository"]) {
	const separator = mapping.indexOf("=");
	const projectId = mapping.slice(0, separator).trim();
	if (separator < 1 || projectId === "" || projectId.length > 512 || projectRepositories.has(projectId)) {
		throw new Error("--project-repository requires a unique projectId=directory argument.");
	}
	projectRepositories.set(projectId, await openRepository(mapping.slice(separator + 1)));
}
if (!projectRepositories.has("pi-personal-agent")) {
	const applicationRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
	projectRepositories.set("pi-personal-agent", new ToolRouter(await realpath(applicationRoot)));
}
for (const mapping of values["coding-repository"]) {
	const separator = mapping.indexOf("=");
	const projectId = mapping.slice(0, separator).trim();
	const path = mapping.slice(separator + 1).trim();
	if (separator < 1 || projectId === "" || projectId.length > 512 || path === "" || writableRepositories.has(projectId)) {
		throw new Error("--coding-repository requires a unique projectId=directory argument.");
	}
	const directory = await realpath(path);
	if (!(await stat(directory)).isDirectory()) throw new Error("Expected a repository directory.");
	writableRepositories.set(projectId, directory);
}
const codingWorkspaces = new CodingWorkspaces(join(dataDir, "coding-workspaces"), writableRepositories);
await mkdir(sessionDir, { recursive: true, mode: 0o700 });
const mavenCache = values["coding-maven-cache"];
const sandboxImage = values["coding-sandbox-image"];
if ((mavenCache !== undefined || sandboxImage !== undefined) &&
	(mavenCache === undefined || sandboxImage === undefined || writableRepositories.size === 0)) {
	throw new Error("Coding sandbox tests require --coding-sandbox-image, --coding-maven-cache and --coding-repository.");
}
const snapshotRoot = join(dataDir, "coding-test-snapshots");
const sandboxExecutionStore = sandboxImage !== undefined && mavenCache !== undefined
	? new SandboxExecutionStore(join(dataDir, "sandbox-executions.sqlite"))
	: undefined;
const sandboxArtifactStore = sandboxImage !== undefined && mavenCache !== undefined
	? new SandboxArtifactStore(join(dataDir, "sandbox-artifacts"))
	: undefined;
const sandboxRuntime = sandboxImage !== undefined && mavenCache !== undefined && sandboxExecutionStore !== undefined
	&& sandboxArtifactStore !== undefined
	? new DockerSandboxRuntime(sandboxImage, await realpath(mavenCache), snapshotRoot, dockerCommand, sandboxExecutionStore, sandboxArtifactStore)
	: undefined;
const codingTests = sandboxRuntime === undefined
	? undefined
	: new CodingTests(join(dataDir, "coding-tests.sqlite"), snapshotRoot, sandboxRuntime);
const sessions = new SessionManager(
	join(dataDir, "sessions.sqlite"),
	createPiRuntime(piEntry, sessionDir, process.cwd()),
);
const memory = new MemoryEngine(join(dataDir, "memory.sqlite"));
memory.longTerm.pruneExpired(Date.now());
const memoryCapture = new MemoryCapture(memory.extractionJobs, memory.rawMemories, memory.candidates, createPiPrompt(piEntry, process.cwd()));
const inbox = new EventInbox(join(dataDir, "inbox.sqlite"));
await codingTests?.reconcile();
const recoveredCodingTests = await codingTests?.recoverAfterRestart(
	codingWorkspaces, (testId) => inbox.codingTasks.approval(testId)?.runId,
) ?? [];
for (const recovery of recoveredCodingTests) {
	inbox.resumeCodingTest(recovery.workspaceId, recovery.testId, recovery.outcome, Date.now(), recovery.sandbox);
}
const scheduler = new Scheduler(join(dataDir, "timers.sqlite"), inbox);
const dailyIntelligenceStore = new DailyIntelligenceStore(join(dataDir, "daily-intelligence.sqlite"));
const bilibiliBrowser = new BilibiliBrowser(join(dataDir, "bilibili-profile"), process.env.BILIBILI_CHROME_PATH);
const dailyIntelligence = new DailyIntelligence(dailyIntelligenceStore, createGitHubSource(), createBilibiliSource(bilibiliBrowser));
scheduler.ensureDailyIntelligence(Date.now());
const trajectories = new TrajectoryStore(join(dataDir, "trajectories.sqlite"));
const evolution = new EvolutionEngine(join(dataDir, "evolution.sqlite"), trajectories);
const evaluation = createPiEvaluationRuntime(piEntry, process.cwd());
const resolveRepository = (projectId: string) => repositoryFor(toolRouter, projectRepositories, projectId);
const contextEvolution = toolRouter === undefined && projectRepositories.size === 0 ? undefined : new JavaContextEvolution(
	evolution, trajectories, memory, resolveRepository, evaluation,
);
const policyEvolution = toolRouter === undefined && projectRepositories.size === 0 ? undefined : new PolicyEvolution(
	evolution, trajectories, memory, resolveRepository, evaluation,
);
const execute = createWorkflow(
	sessions,
	memory,
	trajectories,
	evolution,
	toolRouter,
	calendar === undefined ? undefined : {
		target: calendar.target,
		receipt: (sessionId) => inbox.approvals.receipt(sessionId),
	},
	memoryCapture,
	projectRepositories,
	createPiDelegateRuntime(piEntry, process.cwd()),
	codingWorkspaces,
	codingTests,
	inbox.checkpoints,
	inbox.codingRuns,
	inbox.codingTasks,
);
const server = createGateway(
	{ sessions, memory, inbox, scheduler, trajectories, evolution, execute, bilibiliBrowser, dailyIntelligenceStore, contextEvolution, policyEvolution,
		codingWorkspaces, codingTests }, token,
);
const listening = once(server, "listening");
server.listen(port, "127.0.0.1");
await listening;
const closed = once(server, "close");
const worker = startWorker(inbox, execute, calendar, (date) => dailyIntelligence.run(date, Date.now()), trajectories);
const memoryWorker = memoryCapture.start();
let mailWatcher: ReturnType<typeof startQqMailWatcher> | undefined;
if (qqAddress !== undefined && qqAppPassword !== undefined && calendar !== undefined) {
	const classifyEmail = createRecruitingEmailClassifier(piEntry, process.cwd());
	mailWatcher = startQqMailWatcher(
		{ address: qqAddress, appPassword: qqAppPassword },
		join(dataDir, "mail-cursor.sqlite"),
		inbox.notifications,
		async (email) => {
			const decision = await classifyEmail(email);
			if (decision.kind === "ignore") return;
			if (decision.kind === "review") {
				inbox.notifications.enqueue(email.sourceId, `招聘邮件需要确认：${email.subject}。${decision.reason}`, Date.now());
				return;
			}
			const labels = {
				interview: "面试",
				written_test: "笔试",
				assessment: "测评",
				deadline: "测评截止",
			} as const;
			await calendar.addRecruitingEvent(email, decision.event);
			const time = decision.event.time === null ? "全天" : decision.event.time;
			inbox.notifications.enqueue(
				email.sourceId,
				`已将${labels[decision.event.category]}加入 Outlook 日历：${decision.event.title}，${decision.event.date} ${time}。`,
				Date.now(),
			);
		},
	);
}

async function openRepository(path: string): Promise<ToolRouter> {
	if (path.trim() === "") throw new Error("Expected a repository directory.");
	const directory = await realpath(path);
	if (!(await stat(directory)).isDirectory()) throw new Error("Expected a repository directory.");
	return new ToolRouter(directory);
}
const timer = setInterval(() => scheduler.tick(Date.now()), 1000);
const memoryCleanupTimer = setInterval(() => memory.longTerm.pruneExpired(Date.now()), 60 * 60 * 1000);
console.log("Personal Agent gateway listening", server.address());
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => server.close());
try {
	await Promise.race([closed, worker.done, memoryWorker.done]);
} finally {
	clearInterval(timer);
	clearInterval(memoryCleanupTimer);
	if (server.listening) server.close();
	try {
		await Promise.all([closed, worker.close(), memoryWorker.close(), mailWatcher?.close(), bilibiliBrowser.close()]);
	} finally {
		await memoryCapture.drain();
		evolution.close();
		codingTests?.close();
		sandboxExecutionStore?.close();
		trajectories.close();
		dailyIntelligenceStore.close();
		scheduler.close();
		inbox.close();
		sessions.close();
		memory.close();
	}
}
