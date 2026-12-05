// Verifies reviewed, holdout-gated reductions to the memory token budget.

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

test("通过审阅且反复触及记忆 Token 上限时，经留出验证可降低预算", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "personal-memory-token-budget-"));
	const path = "limits.ts";
	await writeFile(join(root, path), "const ttl = 60;\nconst slots = 5;\nconst minimum = 2;\n");
	await workspaceGit(root, ["init", "--template="]);
	await workspaceGit(root, ["add", "--", path]);
	await workspaceGit(root, ["commit", "--no-gpg-sign", "-m", "固定记忆预算评估源码"]);
	const revision = (await workspaceGit(root, ["rev-parse", "HEAD"])).trim();
	const projectId = "memory-token-budget-project";
	const trajectories = new TrajectoryStore(":memory:");
	const evolution = new EvolutionEngine(":memory:", trajectories);
	const memory = new MemoryEngine(":memory:");
	t.after(async () => {
		memory.close();
		evolution.close();
		trajectories.close();
		await rm(root, { recursive: true, force: true });
	});
	assert.ok(evolution.saveProfile({ kind: "global" }, {
		context: { memoryRanking: "source-first", memoryLimit: 6, memoryTokenBudget: 2_000 },
	}, null, 1));
	const baseline = evolution.resolve("repo-research", null, projectId, 2);
	memory.longTerm.add({
		kind: "semantic", projectId, taskKind: "repo-research", title: "cache budget reference",
		content: "缓存配置资料。".repeat(310), source: path,
		sourceType: "source", sourceRef: path, sourceQuote: "", sourceRevision: revision,
	}, 3, "测试记忆");
	let selectedTokens = 0;
	memory.longTerm.retrieve("repo-research", projectId, "Analyze cache budget", {
		ranking: "source-first", limit: 6, maxTokens: 2_000, onMetrics: (metrics) => { selectedTokens = metrics.selectedTokenEstimate; },
	});
	assert.ok(selectedTokens >= 1_800 && selectedTokens < 2_000);
	for (let index = 0; index < 3; index++) {
		const trace = new RunTrace([], []);
		trace.setRetrieval({ level: "L2", reason: "task_default", scope: "task", candidateLimit: 60, mmrLambda: 0.5,
			disposition: "cache_miss", selectedCount: 1, selectedTokenEstimate: 1_900 });
		const id = trajectories.record({
			sessionId: "training", caseId: `budget-training-${index}`, taskKind: "repo-research",
			taskFingerprint: taskFingerprint(`记忆预算验收任务 ${index}`), profileSnapshot: baseline, preferences: null,
			outcome: "completed", sourceCount: 0, startedAt: index, elapsedMs: 2,
			run: trace.finish({ revision, clean: true }, "completed", 2),
		});
		assert.ok(trajectories.review(id, { outcome: "accepted", missingEvidence: false, corrections: 0 }));
	}
	const repository = new ToolRouter(await realpath(root));
	const service = new PolicyEvolution(evolution, trajectories, memory, () => repository, async (_model, message, _context, usage, tools) => {
		assert.ok(tools);
		const line = Number(message.slice(-1));
		const read = await tools.invoke(REPO_READ, { path, startLine: line, endLine: line });
		assert.equal(read.isError, undefined);
		usage({ tokens: 20, costUsd: 0, costSource: "provider" });
		return `parameter ${line} [${path}:${line}]`;
	});
	const tasks = [1, 2, 3].map((line) => ({
		id: `budget-held-${line}`, message: `Analyze cache budget ${line}`, sources: [path],
		expected: [{ path, line, answerText: `parameter ${line}`,
			sourceText: ["ttl = 60", "slots = 5", "minimum = 2"][line - 1]! }],
	}));
	const input = contextExperimentOf({
		projectId, revision, provider: "mock", model: "pinned", tasks,
	}, "repo-research");
	assert.ok(input);
	const result = await service.propose(input);
	assert.equal(result.kind, "proposed");
	if (result.kind !== "proposed") throw new Error("Reduced memory token budget was not proposed");
	assert.equal(result.candidate.profile.config.context?.memoryTokenBudget, 1_488);
	const metrics = result.candidate.candidate.evaluation.policyExperiment?.tasks[0];
	assert.equal(metrics?.baseline.success, true);
	assert.equal(metrics?.candidate.success, true);
	assert.ok((metrics?.candidate.context.selectedTokenEstimate ?? 0) < (metrics?.baseline.context.selectedTokenEstimate ?? 0));
	assert.equal(evolution.approvePolicy(projectId, "repo-research", result.candidate.profile.version, 4), true);
	assert.equal(evolution.resolve("repo-research", null, projectId, 5).config.context?.memoryTokenBudget, 1_488);
});
