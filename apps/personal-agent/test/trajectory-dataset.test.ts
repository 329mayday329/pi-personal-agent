import assert from "node:assert/strict";
import { test } from "node:test";
import { replayRun, RunTrace } from "../src/run-trace.ts";
import { REPO_READ, REPO_SEARCH } from "../src/runtime-tools.ts";
import { assessTrajectoryDataset, trajectoryJsonl } from "../src/trajectory-dataset.ts";
import { TrajectoryStore } from "../src/trajectory-store.ts";

test("筛选通过验收的多步轨迹，输出脱敏 JSONL 并保留可复核的摘要", (t) => {
	const store = new TrajectoryStore(":memory:");
	t.after(() => store.close());
	const source = "PrivateClass.ts";
	const query = "PRIVATE_LOOKUP";
	const reply = "private code with token fixture";
	const runTrace = new RunTrace([{ id: "saved-memory", version: 1, kind: "semantic", reasons: ["private-memory-reason"] }], []);
	runTrace.setRetrieval({ level: "L2", reason: "task_default", scope: "task", candidateLimit: 60, mmrLambda: 0.7,
		disposition: "cache_miss", elapsedMs: 12.5, candidateCount: 18, fullTextCandidateCount: 7,
		selectedCount: 1, selectedTokenEstimate: 42 });
	const plan = runTrace.planning({
		kind: "plan", revision: 1, cause: "initial",
		tasks: [{ id: "private-lookup", dependsOn: [] }, { id: "private-check", dependsOn: ["private-lookup"] }],
	}, [1]);
	const step = runTrace.planning({ kind: "delegate", revision: 1, taskId: "private-lookup" }, [plan]);
	runTrace.startTool(REPO_SEARCH, { query }, step)({ text: reply }, 8);
	runTrace.startTool(REPO_READ, { path: source, startLine: 1, endLine: 2 }, step)({ text: `${source}\n1: ${reply}` }, 3);
	const revision = "a".repeat(40);
	const run = runTrace.finish({ revision, clean: true }, "completed", 21);
	assert.deepEqual(replayRun(run).divergences, []);
	assert.equal(replayRun(run, ({ observation }) => observation.kind === "returned"
		? { ...observation, digest: "different" } : observation).divergences.length, 2);
	const record = (projectId: string, dirty = false) => store.record({
		sessionId: "private-session", caseId: "private-case", taskKind: "repo-research", startedAt: 10,
		preferences: null, elapsedMs: 21, outcome: "completed", sourceCount: 0,
		profileSnapshot: { capturedAt: 10, taskKind: "repo-research", projectId, config: {},
			profileVersions: [{ profileId: "task:repo-research", version: 5, scope: { kind: "task", taskKind: "repo-research" } }] },
		run: { ...run, repository: { revision, clean: !dirty } },
	});
	const first = record("shortlink-main");
	const second = record("AfterSaleFlow-Agent");
	const unreviewed = record("AfterSaleFlow-Agent", true);
	for (const id of [first, second]) assert.equal(store.review(id, {
		outcome: "accepted", missingEvidence: false, corrections: 0, reward: 0.92,
	}), true);
	const runs = store.exportRuns({ reviewedOnly: false, limit: 10, offset: 0 });
	const report = assessTrajectoryDataset(runs);
	assert.equal(report.ready, 2);
	assert.deepEqual(report.assessments.find(({ runId }) => runId === unreviewed)?.issues, ["missing_baseline", "missing_review"]);
	const jsonl = trajectoryJsonl(runs);
	assert.equal(jsonl, trajectoryJsonl(runs));
	assert.doesNotMatch(jsonl, /PRIVATE_LOOKUP|PrivateClass|private code|private-case|private-session|private-lookup|saved-memory|shortlink-main|AfterSaleFlow-Agent/);
	const rows = jsonl.trim().split("\n").map((line) => JSON.parse(line));
	assert.equal(rows.length, 2);
	assert.equal(rows[0].schemaVersion, 3);
	assert.deepEqual(rows[0].profileVersions, [5]);
	assert.equal(rows[0].repositoryRevision, revision);
	assert.equal(rows[0].reward, 0.92);
	assert.deepEqual(rows[0].steps.find(({ kind }: { kind: string }) => kind === "plan").nodes,
		[{ task: 1, dependsOn: [] }, { task: 2, dependsOn: [1] }]);
	assert.deepEqual(rows[0].steps.find(({ kind }: { kind: string }) => kind === "context").retrieval, {
		level: "L2", reason: "task_default", scope: "task", candidateLimit: 60, mmrLambda: 0.7,
		disposition: "cache_miss", elapsedMs: 12.5, candidateCount: 18, fullTextCandidateCount: 7,
		selectedCount: 1, selectedTokenEstimate: 42,
	});
	assert.ok(rows[0].steps.filter(({ kind }: { kind: string }) => kind === "tool").every(
		({ observation }: { observation: { digest?: string } }) => observation.digest?.length === 64,
	));
});

test("合并 Repo Coding 重试轨迹并导出角色 Action、Observation", (t) => {
	const store = new TrajectoryStore(":memory:");
	t.after(() => store.close());
	const revision = "a".repeat(40);
	const workspaceDigest = "b".repeat(64);
	const createRun = (elapsedMs: number) => {
		const trace = new RunTrace([], []);
		const plan = trace.planning({ kind: "plan", revision: 1, cause: "initial", tasks: [
			{ id: "implement-fix", role: "code", dependsOn: [] },
			{ id: "select-test", role: "test", dependsOn: ["implement-fix"] },
			{ id: "review-change", role: "review", dependsOn: ["select-test"] },
		] }, [1]);
		const delegated = trace.planning({ kind: "delegate", revision: 1, taskId: "implement-fix" }, [plan]);
		trace.startTool(REPO_SEARCH, { query: "PRIVATE_QUERY" }, delegated)({ text: "PRIVATE_SEARCH_RESULT" }, 8);
		trace.startTool(REPO_READ, { path: "PrivateSource.java", startLine: 1, endLine: 1 }, delegated)(
			{ text: "PrivateSource.java\n1: PRIVATE_SOURCE_LINE" }, 3);
		for (const action of [
			{ taskId: "implement-fix", role: "code" as const, action: "implement" as const, outcome: "completed" as const },
			{ taskId: "select-test", role: "test" as const, action: "select_test" as const, outcome: "approval_required" as const },
			{ taskId: "select-test", role: "test" as const, action: "execute_test" as const, outcome: "passed" as const },
			{ taskId: "review-change", role: "review" as const, action: "review" as const, outcome: "accepted" as const },
		]) trace.planning({ kind: "coding_action", revision: 1, ...action,
			inputDigest: workspaceDigest, resultDigest: "c".repeat(64), resultLength: 42 }, [delegated]);
		return trace.finish(null, "completed", elapsedMs);
	};
	const traceInput = (run: ReturnType<typeof createRun>) => ({
		sessionId: "private-session", eventId: "coding-event", taskKind: "repo-coding" as const,
		preferences: null, sourceCount: 0, startedAt: 10, elapsedMs: 90, outcome: "completed", run,
		profileSnapshot: { capturedAt: 10, taskKind: "repo-coding" as const, projectId: "private-project", config: {},
			profileVersions: [{ profileId: "task:repo-coding", version: 7, scope: { kind: "task" as const, taskKind: "repo-coding" as const } }] },
		workspace: { id: "workspace", projectId: "private-project", baseline: revision, source: "git" as const },
	});
	const id = store.record(traceInput(createRun(90)));
	assert.equal(store.review(id, { outcome: "accepted", missingEvidence: false, corrections: 0, reward: 0.95 }), true);
	assert.equal(store.record(traceInput(createRun(100))), id);
	assert.equal(store.recent(10).filter(({ eventId }) => eventId === "coding-event").length, 1);
	assert.equal(store.get(id)?.review, undefined);
	assert.equal(store.review(id, { outcome: "accepted", missingEvidence: false, corrections: 0, reward: 0.95 }), true);
	const runs = store.exportRuns({ taskKind: "repo-coding", reviewedOnly: true, limit: 10, offset: 0 });
	assert.equal(assessTrajectoryDataset(runs).ready, 1);
	const jsonl = trajectoryJsonl(runs);
	assert.doesNotMatch(jsonl, /PRIVATE_QUERY|PRIVATE_SEARCH_RESULT|PrivateSource|PRIVATE_SOURCE_LINE|private-project|private-session/);
	const row = JSON.parse(jsonl.trim()) as { schemaVersion: number; steps: { kind: string; action?: string }[] };
	assert.equal(row.schemaVersion, 3);
	assert.deepEqual(row.steps.filter(({ kind }) => kind === "coding_action").map(({ action }) => action),
		["implement", "select_test", "execute_test", "review"]);
});
