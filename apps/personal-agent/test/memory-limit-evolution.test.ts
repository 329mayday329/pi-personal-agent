// Verifies memory selection limits learned from reviewed retrieval traces.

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
import { REPO_READ } from "../src/runtime-tools.ts";
import { ToolRouter } from "../src/tool-router.ts";
import { TrajectoryStore } from "../src/trajectory-store.ts";
import type { HarnessProfileConfig } from "../src/harness-profile.ts";
import type { EvaluationRuntime } from "../src/pi-runtime.ts";

test("缺失证据且达到记忆条数上限时，留出验证可批准增加一条", async (t) => {
	const fixture = await policyFixture("memory-limit-increase", "memory-limit-increase", {
		context: { memoryRanking: "source-first", memoryLimit: 2, memoryTokenBudget: 3_000, retrievalDepth: "L3" },
	});
	t.after(fixture.close);
	for (const [index, marker] of ["first reference", "second reference", "memory-limit-marker"].entries()) {
		fixture.memory.longTerm.add({
			kind: "semantic", projectId: fixture.projectId, taskKind: "java-research",
			title: marker === "memory-limit-marker" ? "project note" : "cache budget reference",
			content: marker === "first reference" ? "cache budget reference alpha redis session timeout concurrency" :
				marker === "second reference" ? "cache budget reference beta sqlite index ranking token" :
				"cache budget alpha redis session timeout concurrency memory-limit-marker", source: fixture.path,
			sourceType: "source", sourceRef: fixture.path, sourceQuote: "", sourceRevision: fixture.revision,
		}, 30 - index, "测试记忆");
	}
	const query = "Analyze cache budget 1";
	const baselineMemories = fixture.memory.longTerm.retrieve("repo-research", fixture.projectId, query, {
		ranking: "source-first", limit: 2, maxTokens: 3_000, memoryScope: "project",
	});
	const expandedMemories = fixture.memory.longTerm.retrieve("repo-research", fixture.projectId, query, {
		ranking: "source-first", limit: 3, maxTokens: 3_000, memoryScope: "project",
	});
	assert.equal(baselineMemories.some(({ entry }) => entry.content.includes("memory-limit-marker")), false);
	assert.equal(expandedMemories.some(({ entry }) => entry.content.includes("memory-limit-marker")), true);
	for (let index = 0; index < 3; index++) {
		const trace = new RunTrace([], []);
		trace.setRetrieval({ level: "L3", reason: "task_default", scope: "project", candidateLimit: 60, mmrLambda: 0.5,
			disposition: "cache_miss", selectedCount: 2, selectedTokenEstimate: 500 });
		const id = fixture.trajectories.record({
			sessionId: "training", caseId: `limit-increase-${index}`, taskKind: "repo-research",
			taskFingerprint: taskFingerprint(`记忆条数训练任务 ${index}`), profileSnapshot: fixture.baseline, preferences: null,
			outcome: "completed", sourceCount: 0, startedAt: index, elapsedMs: 2,
			run: trace.finish({ revision: fixture.revision, clean: true }, "completed", 2),
		});
		assert.ok(fixture.trajectories.review(id, { outcome: "needs_correction", missingEvidence: true, corrections: 0 }));
	}
	const service = new PolicyEvolution(fixture.evolution, fixture.trajectories, fixture.memory, () => fixture.repository,
		evaluationRuntime(fixture, "memory-limit-marker"));
	const input = experimentInput(fixture, "limit-increase");
	const result = await service.propose(input);
	assert.equal(result.kind, "proposed");
	if (result.kind !== "proposed") throw new Error("Increased memory limit was not proposed");
	assert.equal(result.candidate.profile.config.context?.memoryLimit, 3);
	assert.equal(result.candidate.candidate.evaluation.policyExperiment?.tasks[0]?.baseline.success, false);
	assert.equal(result.candidate.candidate.evaluation.policyExperiment?.tasks[0]?.candidate.success, true);
	assert.equal(fixture.evolution.approvePolicy(fixture.projectId, "repo-research", result.candidate.profile.version, 4), true);
	assert.equal(fixture.evolution.resolve("repo-research", null, fixture.projectId, 5).config.context?.memoryLimit, 3);
});

test("连续通过审阅且达到记忆条数上限时，留出验证可批准减少一条", async (t) => {
	const fixture = await policyFixture("memory-limit-decrease", "memory-limit-decrease", {
		context: { memoryRanking: "source-first", memoryLimit: 3, memoryTokenBudget: 3_000 },
	});
	t.after(fixture.close);
	for (let index = 0; index < 3; index++) {
		fixture.memory.longTerm.add({
			kind: "semantic", projectId: fixture.projectId, taskKind: "repo-research", title: "cache budget reference",
			content: `cache budget reference supporting note ${index}`, source: fixture.path,
			sourceType: "source", sourceRef: fixture.path, sourceQuote: "", sourceRevision: fixture.revision,
		}, 30 - index, "测试记忆");
	}
	for (let index = 0; index < 3; index++) {
		const trace = new RunTrace([], []);
		trace.setRetrieval({ level: "L2", reason: "task_default", scope: "task", candidateLimit: 60, mmrLambda: 0.5,
			disposition: "cache_miss", selectedCount: 3, selectedTokenEstimate: 600 });
		const id = fixture.trajectories.record({
			sessionId: "training", caseId: `limit-decrease-${index}`, taskKind: "repo-research",
			taskFingerprint: taskFingerprint(`记忆条数验收任务 ${index}`), profileSnapshot: fixture.baseline, preferences: null,
			outcome: "completed", sourceCount: 0, startedAt: index, elapsedMs: 2,
			run: trace.finish({ revision: fixture.revision, clean: true }, "completed", 2),
		});
		assert.ok(fixture.trajectories.review(id, { outcome: "accepted", missingEvidence: false, corrections: 0 }));
	}
	const service = new PolicyEvolution(fixture.evolution, fixture.trajectories, fixture.memory, () => fixture.repository,
		evaluationRuntime(fixture));
	const result = await service.propose(experimentInput(fixture, "limit-decrease"));
	assert.equal(result.kind, "proposed");
	if (result.kind !== "proposed") throw new Error("Reduced memory limit was not proposed");
	assert.equal(result.candidate.profile.config.context?.memoryLimit, 2);
	const metrics = result.candidate.candidate.evaluation.policyExperiment?.tasks[0];
	assert.equal(metrics?.baseline.success, true);
	assert.equal(metrics?.candidate.success, true);
	assert.ok((metrics?.candidate.context.selectedTokenEstimate ?? 0) < (metrics?.baseline.context.selectedTokenEstimate ?? 0));
	assert.equal(fixture.evolution.approvePolicy(fixture.projectId, "repo-research", result.candidate.profile.version, 4), true);
	assert.equal(fixture.evolution.resolve("repo-research", null, fixture.projectId, 5).config.context?.memoryLimit, 2);
});

async function policyFixture(prefix: string, projectId: string, config: HarnessProfileConfig) {
	const root = await mkdtemp(join(tmpdir(), `personal-${prefix}-`));
	const path = "limits.ts";
	await writeFile(join(root, path), "const ttl = 60;\nconst slots = 5;\nconst minimum = 2;\n");
	await workspaceGit(root, ["init", "--template="]);
	await workspaceGit(root, ["add", "--", path]);
	await workspaceGit(root, ["commit", "--no-gpg-sign", "-m", "固定记忆条数评估源码"]);
	const revision = (await workspaceGit(root, ["rev-parse", "HEAD"])).trim();
	const trajectories = new TrajectoryStore(":memory:");
	const evolution = new EvolutionEngine(":memory:", trajectories);
	const memory = new MemoryEngine(":memory:");
	assert.ok(evolution.saveProfile({ kind: "global" }, config, null, 1));
	const baseline = evolution.resolve("repo-research", null, projectId, 2);
	return {
		projectId, path, revision, trajectories, evolution, memory, baseline,
		repository: new ToolRouter(await realpath(root)),
		close: async () => {
			memory.close();
			evolution.close();
			trajectories.close();
			await rm(root, { recursive: true, force: true });
		},
	};
}

function experimentInput(fixture: Awaited<ReturnType<typeof policyFixture>>, prefix: string) {
	const tasks = [1, 2, 3].map((line) => ({
		id: `${prefix}-held-${line}`, message: `Analyze cache budget ${line}`, sources: [fixture.path],
		expected: [{ path: fixture.path, line, answerText: `parameter ${line}`,
			sourceText: ["ttl = 60", "slots = 5", "minimum = 2"][line - 1]! }],
	}));
	const input = contextExperimentOf({
		projectId: fixture.projectId, revision: fixture.revision, provider: "mock", model: "pinned", tasks,
	}, "repo-research");
	assert.ok(input);
	return input;
}

function evaluationRuntime(fixture: Awaited<ReturnType<typeof policyFixture>>, requiredContext?: string): EvaluationRuntime {
	return async (_model, message, context, usage, tools) => {
		assert.ok(tools);
		const line = Number(message.slice(-1));
		const read = await tools.invoke(REPO_READ, { path: fixture.path, startLine: line, endLine: line });
		assert.equal(read.isError, undefined);
		usage({ tokens: 20, costUsd: 0, costSource: "provider" });
		if (requiredContext !== undefined && !context.includes(requiredContext)) return "Not enough evidence";
		return `parameter ${line} [${fixture.path}:${line}]`;
	};
}
