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
	const runTrace = new RunTrace([{ id: "saved-memory", version: 1, kind: "project_fact", reasons: ["private-memory-reason"] }], []);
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
	assert.deepEqual(rows[0].profileVersions, [5]);
	assert.equal(rows[0].repositoryRevision, revision);
	assert.equal(rows[0].reward, 0.92);
	assert.deepEqual(rows[0].steps.find(({ kind }: { kind: string }) => kind === "plan").nodes,
		[{ task: 1, dependsOn: [] }, { task: 2, dependsOn: [1] }]);
	assert.ok(rows[0].steps.filter(({ kind }: { kind: string }) => kind === "tool").every(
		({ observation }: { observation: { digest?: string } }) => observation.digest?.length === 64,
	));
});
