import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { workspaceGit } from "../src/coding-workspace.ts";
import { EvolutionEngine } from "../src/evolution-engine.ts";
import { contextExperimentOf } from "../src/java-context-experiment.ts";
import { MemoryEngine } from "../src/memory-engine.ts";
import { PolicyEvolution } from "../src/policy-evolution.ts";
import { RunTrace, taskFingerprint } from "../src/run-trace.ts";
import { REPO_READ, REPO_SEARCH } from "../src/runtime-tools.ts";
import { ToolRouter } from "../src/tool-router.ts";
import { TrajectoryStore } from "../src/trajectory-store.ts";

test("仓库策略来自历史反馈，在相同留出任务上验证后才能部署和回滚", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "personal-policy-evolution-"));
	const traces = new TrajectoryStore(":memory:");
	const evolution = new EvolutionEngine(":memory:", traces);
	const memory = new MemoryEngine(":memory:");
	t.after(async () => {
		memory.close();
		evolution.close();
		traces.close();
		await rm(root, { recursive: true, force: true });
	});
	const path = "limits.ts";
	await writeFile(join(root, path), "const ttl = 60;\nconst slots = 5;\nconst minimum = 2;\n");
	await workspaceGit(root, ["init", "--template="]);
	await workspaceGit(root, ["add", "--", path]);
	await workspaceGit(root, ["commit", "--no-gpg-sign", "-m", "固定评估源码"]);
	const revision = (await workspaceGit(root, ["rev-parse", "HEAD"])).trim();
	const projectId = "example";
	const scope = { kind: "project-task", projectId, taskKind: "repo-research" } as const;
	assert.ok(evolution.saveProfile({ kind: "global" }, {
		context: { maxInputTokens: 60, maxOutputTokens: 10, safetyMargin: 10, memoryTokenBudget: 2_000 },
	}, null, 1));
	const baseline = evolution.resolve("repo-research", null, projectId, 2);
	memory.longTerm.add({
		kind: "semantic", projectId, taskKind: "repo-research", title: "参数检查的历史记忆",
		content: "历史上下文用于解释参数校验和项目约束。".repeat(30), source: path,
		sourceType: "source", sourceRef: path, sourceQuote: "", sourceRevision: revision,
	}, 3, "测试记忆");
	for (let index = 0; index < 3; index++) {
		const trace = new RunTrace([], []);
		trace.setRetrieval({ level: "L2", reason: "task_default", scope: "task", candidateLimit: 60, mmrLambda: 0.5,
			disposition: "cache_miss", candidateCount: 12, fullTextCandidateCount: 8, selectedCount: 4, selectedTokenEstimate: 1_900 });
		trace.planning({ kind: "plan", revision: 1, cause: "initial", tasks: [{ id: "a", dependsOn: [] }, { id: "b", dependsOn: [] }] }, [1]);
		const id = traces.record({
			sessionId: "training", caseId: `train-${index}`, taskKind: "repo-research", taskFingerprint: taskFingerprint(`training ${index}`),
			profileSnapshot: baseline, preferences: null, outcome: "completed", sourceCount: 0, startedAt: index, elapsedMs: 2,
			toolCalls: [{ name: REPO_READ, outcome: "failed", elapsedMs: 1 }],
			run: trace.finish({ revision, clean: true }, "completed", 2),
		});
		assert.ok(traces.review(id, { outcome: "needs_correction", missingEvidence: true, corrections: 1 }));
	}
	const frozen = new ToolRouter(await realpath(root));
	let regress = false;
	const calls: string[] = [];
	const service = new PolicyEvolution(evolution, traces, memory, () => frozen, async (model, message, context, usage, tools) => {
		assert.deepEqual(model, { provider: "mock", model: "pinned" });
		assert.ok(tools);
		const candidate = context.includes("先列出关键子问题");
		assert.equal(tools.names[0], REPO_SEARCH);
		const line = Number(message.slice(-1));
		const read = await tools.invoke(REPO_READ, { path, startLine: line, endLine: line });
		assert.equal(read.isError, undefined);
		assert.match(read.text, /const /);
		calls.push(`${line}:${candidate}`);
		usage({ tokens: candidate ? 24 : 32, costUsd: 0, costSource: "provider" });
		if ((!candidate && line === 2 && !regress) || (candidate && regress)) return "未完成";
		return `参数 ${line} [${path}:${line}]`;
	});
	const tasks = [1, 2, 3].map((line, index) => ({
		id: `held-${line}`, message: `核对参数 ${line}`, sources: [path],
		expected: [{ path, line, answerText: `参数 ${line}`, sourceText: ["ttl = 60", "slots = 5", "minimum = 2"][index] }],
	}));
	const input = contextExperimentOf({ projectId, revision, provider: "mock", model: "pinned", tasks }, "repo-research");
	assert.ok(input);
	const overlap = await service.propose({ ...input, tasks: [{ ...tasks[0], id: "train-1" }, ...tasks.slice(1)] });
	assert.equal(overlap.kind, "task_overlap");
	regress = true;
	const rejected = await service.propose(input);
	assert.equal(rejected.kind, "rejected");
	assert.equal(evolution.approvePolicy(projectId, "repo-research", rejected.candidate.profile.version, 10), false);
	regress = false;
	calls.length = 0;
	const result = await service.propose(input);
	assert.equal(result.kind, "proposed");
	assert.deepEqual(calls, ["1:false", "1:true", "2:true", "2:false", "3:false", "3:true"]);
	const experiment = result.candidate.candidate.evaluation.policyExperiment;
	assert.equal(experiment?.tasks[1]?.baseline.success, false);
	assert.equal(experiment?.tasks[1]?.candidate.success, true);
	assert.equal(experiment?.tasks[1]?.candidate.tokens, 24);
	assert.ok((experiment?.tasks[1]?.baseline.context.inputTokenEstimate ?? 0) > 0);
	assert.ok((experiment?.tasks[1]?.candidate.context.selectedTokenEstimate ?? 0) > 0);
	assert.equal(experiment?.tasks[1]?.baseline.context.compressionLevel, "hard");
	assert.ok((experiment?.tasks[1]?.baseline.context.omittedBlockCount ?? 0) > 0);
	assert.deepEqual(result.candidate.profile.config.workflow, { execution: "parallel", maxParallel: 2 });
	assert.equal(result.candidate.profile.config.context?.memoryTokenBudget, 2_512);
	assert.equal(evolution.active(scope), null);
	assert.ok(evolution.approvePolicy(projectId, "repo-research", result.candidate.profile.version, 20));
	assert.equal(evolution.resolve("repo-research", null, projectId, 21).config.context?.memoryRanking, "source-first");
	assert.equal(evolution.resolve("repo-research", null, projectId, 21).config.context?.memoryTokenBudget, 2_512);
	assert.equal(evolution.resolve("java-research", null, projectId, 21).config.context?.memoryRanking, undefined);
	assert.ok(evolution.selectProfile(scope, null, 22));
	assert.equal(evolution.resolve("repo-research", null, projectId, 23).config.context?.memoryRanking, undefined);
});

test("策略学习按任务类型隔离，Java 与仓库研究各自比较并部署 Profile", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "personal-policy-task-type-"));
	const traces = new TrajectoryStore(":memory:");
	const evolution = new EvolutionEngine(":memory:", traces);
	const memory = new MemoryEngine(":memory:");
	t.after(async () => {
		memory.close();
		evolution.close();
		traces.close();
		await rm(root, { recursive: true, force: true });
	});
	const path = "Config.java";
	await writeFile(join(root, path), "class Config {\n  int ttl = 60;\n  int slots = 5;\n  int minimum = 2;\n}\n");
	await workspaceGit(root, ["init", "--template="]);
	await workspaceGit(root, ["add", "--", path]);
	await workspaceGit(root, ["commit", "--no-gpg-sign", "-m", "固定 Java 评估源码"]);
	const revision = (await workspaceGit(root, ["rev-parse", "HEAD"])).trim();
	const projectId = "java-profile-scope";
	const baseline = evolution.resolve("java-research", null, projectId, 1);
	for (let index = 0; index < 3; index++) {
		const trace = new RunTrace([], []);
		trace.planning({ kind: "plan", revision: 1, cause: "initial", tasks: [
			{ id: "read-a", dependsOn: [] }, { id: "read-b", dependsOn: [] },
		] }, [1]);
		const id = traces.record({
			sessionId: "training", caseId: `java-train-${index}`, taskKind: "java-research",
			taskFingerprint: taskFingerprint(`java training ${index}`), profileSnapshot: baseline, preferences: null,
			outcome: "completed", sourceCount: 0, startedAt: index, elapsedMs: 2,
			toolCalls: [{ name: REPO_READ, outcome: "failed", elapsedMs: 1 }],
			run: trace.finish({ revision, clean: true }, "completed", 2),
		});
		assert.ok(traces.review(id, { outcome: "needs_correction", missingEvidence: true, corrections: 1 }));
	}
	const frozen = new ToolRouter(await realpath(root));
	const service = new PolicyEvolution(evolution, traces, memory, () => frozen, async (_model, message, context, usage, tools) => {
		assert.ok(tools);
		assert.equal(tools.names[0], REPO_SEARCH);
		const candidate = context.includes("先列出关键子问题");
		const line = Number(message.slice(-1));
		const sourceLine = line + 1;
		const read = await tools.invoke(REPO_READ, { path, startLine: sourceLine, endLine: sourceLine });
		assert.equal(read.isError, undefined);
		usage({ tokens: candidate ? 20 : 30, costUsd: 0, costSource: "provider" });
		if (!candidate && line === 2) return "未完成";
		return `参数 ${line} [${path}:${sourceLine}]`;
	});
	const tasks = [1, 2, 3].map((line) => ({
		id: `java-held-${line}`, message: `核对配置 ${line}`, sources: [path],
		expected: [{ path, line: line + 1, answerText: `参数 ${line}`, sourceText: [`ttl = 60`, `slots = 5`, `minimum = 2`][line - 1]! }],
	}));
	const input = contextExperimentOf({ projectId, revision, provider: "mock", model: "java-model", tasks }, "java-research");
	assert.ok(input);
	const result = await service.propose(input);
	assert.equal(result.kind, "proposed");
	if (result.kind !== "proposed") throw new Error("Java research policy was not proposed");
	assert.equal(result.candidate.candidate.evaluation.policyExperiment?.taskKind, "java-research");
	assert.equal(result.candidate.profile.config.context?.memoryTokenBudget, undefined);
	assert.equal(evolution.active({ kind: "project-task", projectId, taskKind: "repo-research" }), null);
	assert.ok(evolution.approvePolicy(projectId, "java-research", result.candidate.profile.version, 20));
	assert.equal(evolution.resolve("java-research", null, projectId, 21).config.planning?.mode, "guided");
	assert.equal(evolution.resolve("repo-research", null, projectId, 21).config.planning?.mode, undefined);
});

test("反复缺少证据且记忆预算未用满时，通过留出任务验证后扩大默认检索范围", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "personal-policy-retrieval-depth-"));
	const traces = new TrajectoryStore(":memory:");
	const evolution = new EvolutionEngine(":memory:", traces);
	const memory = new MemoryEngine(":memory:");
	t.after(async () => {
		memory.close();
		evolution.close();
		traces.close();
		await rm(root, { recursive: true, force: true });
	});
	const path = "limits.ts";
	await writeFile(join(root, path), "const ttl = 60;\nconst slots = 5;\nconst minimum = 2;\n");
	await workspaceGit(root, ["init", "--template="]);
	await workspaceGit(root, ["add", "--", path]);
	await workspaceGit(root, ["commit", "--no-gpg-sign", "-m", "固定检索深度评估源码"]);
	const revision = (await workspaceGit(root, ["rev-parse", "HEAD"])).trim();
	const projectId = "retrieval-depth-project";
	assert.ok(evolution.saveProfile({ kind: "global" }, { context: { memoryRanking: "source-first", memoryTokenBudget: 3_000 } }, null, 1));
	const baseline = evolution.resolve("repo-research", null, projectId, 2);
	memory.longTerm.add({
		kind: "semantic", projectId, taskKind: "java-research", title: "跨任务缓存策略",
		content: "retrieval-depth-marker 用于核对缓存参数的项目级历史资料。", source: path,
		sourceType: "source", sourceRef: path, sourceQuote: "", sourceRevision: revision,
	}, 3, "测试项目记忆");
	for (let index = 0; index < 3; index++) {
		const trace = new RunTrace([], []);
		trace.setRetrieval({ level: "L2", reason: "task_default", scope: "task", candidateLimit: 60, mmrLambda: 0.5,
			disposition: "cache_miss", selectedCount: 1, selectedTokenEstimate: 500 });
		const id = traces.record({
			sessionId: "training", caseId: `retrieval-train-${index}`, taskKind: "repo-research",
			taskFingerprint: taskFingerprint(`历史任务 ${index}`), profileSnapshot: baseline, preferences: null,
			outcome: "completed", sourceCount: 0, startedAt: index, elapsedMs: 2,
			run: trace.finish({ revision, clean: true }, "completed", 2),
		});
		assert.ok(traces.review(id, { outcome: "needs_correction", missingEvidence: true, corrections: 0 }));
	}
	const frozen = new ToolRouter(await realpath(root));
	const service = new PolicyEvolution(evolution, traces, memory, () => frozen, async (_model, message, context, usage, tools) => {
		assert.ok(tools);
		const line = Number(message.slice(-1));
		const read = await tools.invoke(REPO_READ, { path, startLine: line, endLine: line });
		assert.equal(read.isError, undefined);
		usage({ tokens: 20, costUsd: 0, costSource: "provider" });
		if (!context.includes("retrieval-depth-marker")) return "未完成";
		return `参数 ${line} [${path}:${line}]`;
	});
	const tasks = [1, 2, 3].map((line) => ({
		id: `retrieval-held-${line}`, message: `分析 retrieval-depth-marker ${line}`, sources: [path],
		expected: [{ path, line, answerText: `参数 ${line}`, sourceText: ["ttl = 60", "slots = 5", "minimum = 2"][line - 1]! }],
	}));
	const input = contextExperimentOf({
		projectId, revision, provider: "mock", model: "pinned", tasks,
	}, "repo-research");
	assert.ok(input);
	const result = await service.propose(input);
	assert.equal(result.kind, "proposed");
	if (result.kind !== "proposed") throw new Error("Deeper retrieval policy was not proposed");
	assert.equal(result.candidate.profile.config.context?.retrievalDepth, "L3");
	assert.equal(result.candidate.candidate.evaluation.policyExperiment?.tasks[0]?.baseline.success, false);
	assert.equal(result.candidate.candidate.evaluation.policyExperiment?.tasks[0]?.candidate.success, true);
	assert.equal(evolution.approvePolicy(projectId, "repo-research", result.candidate.profile.version, 4), true);
	assert.equal(evolution.resolve("repo-research", null, projectId, 5).config.context?.retrievalDepth, "L3");
});
