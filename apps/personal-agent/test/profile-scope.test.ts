import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { EvolutionEngine } from "../src/evolution-engine.ts";
import { profileConfigOf, profileScopeOf } from "../src/profile-input.ts";
import { TrajectoryStore } from "../src/trajectory-store.ts";

test("项目 Profile 可按任意任务类型隔离、持久化并参与自动选择", async (context) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-profile-scope-"));
	const databasePath = join(directory, "evolution.sqlite");
	const trajectories = new TrajectoryStore(":memory:");
	let evolution = new EvolutionEngine(databasePath, trajectories);
	context.after(async () => {
		evolution.close();
		trajectories.close();
		await rm(directory, { recursive: true, force: true });
	});
	const projectId = "shortlink-main";
	const research = { kind: "project-task", projectId, taskKind: "repo-research" } as const;
	const coding = { kind: "project-task", projectId, taskKind: "repo-coding" } as const;
	assert.deepEqual(profileScopeOf(coding), coding);
	assert.equal(profileScopeOf({ kind: "project-task", projectId, taskKind: "unknown" }), undefined);
	assert.ok(evolution.saveProfile(research, { context: { evidenceOrder: ["architecture", "call-chain"] } }, null, 1));
	assert.ok(evolution.saveProfile(coding, { planning: { mode: "guided" } }, null, 2));
	evolution.close();
	evolution = new EvolutionEngine(databasePath, trajectories);
	assert.equal(evolution.resolve("repo-research", null, projectId, 3).config.context?.evidenceOrder?.[0], "architecture");
	assert.equal(evolution.resolve("repo-coding", null, projectId, 3).config.planning?.mode, "guided");
	assert.equal(evolution.resolve("calendar", null, projectId, 3).config.context, undefined);
});

test("migrates legacy project Profiles while preserving their active version", async (context) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-profile-migration-"));
	const databasePath = join(directory, "evolution.sqlite");
	const trajectories = new TrajectoryStore(":memory:");
	let evolution = new EvolutionEngine(databasePath, trajectories);
	context.after(async () => {
		evolution.close();
		trajectories.close();
		await rm(directory, { recursive: true, force: true });
	});
	const projectId = "shortlink-main";
	const scope = { kind: "project-task", projectId, taskKind: "repo-research" } as const;
	const saved = evolution.saveProfile(scope, { context: { memoryLimit: 0, memoryTokenBudget: 512 } }, null, 1);
	assert.ok(saved);
	evolution.close();
	const legacy = new DatabaseSync(databasePath);
	legacy.prepare("UPDATE harness_profiles SET scope_key = ? WHERE scope_kind = 'project-task'").run(projectId);
	legacy.prepare("UPDATE profile_deployments SET scope_key = ? WHERE scope_kind = 'project-task'").run(projectId);
	legacy.prepare("DELETE FROM profile_scope_migrations WHERE id = 1").run();
	legacy.close();
	evolution = new EvolutionEngine(databasePath, trajectories);
	assert.equal(evolution.active(scope)?.profile.version, saved.profile.version);
	assert.equal(evolution.resolve("repo-research", null, projectId, 2).config.context?.memoryLimit, 0);
	assert.equal(evolution.resolve("repo-research", null, projectId, 2).config.context?.memoryTokenBudget, 512);
	assert.equal(evolution.active({ kind: "project-task", projectId, taskKind: "repo-coding" }), null);
});

test("validates memory token budgets at the profile input boundary", () => {
	assert.deepEqual(profileConfigOf({ context: { memoryTokenBudget: 32_000 } }), { context: { memoryTokenBudget: 32_000 } });
	assert.equal(profileConfigOf({ context: { memoryTokenBudget: 32_001 } }), undefined);
	assert.equal(profileConfigOf({ context: { memoryTokenBudget: -1 } }), undefined);
	assert.deepEqual(profileConfigOf({ context: { maxInputTokens: 128_000, maxOutputTokens: 16_000, safetyMargin: 2_000 } }),
		{ context: { maxInputTokens: 128_000, maxOutputTokens: 16_000, safetyMargin: 2_000 } });
	assert.equal(profileConfigOf({ context: { maxInputTokens: 10_000, maxOutputTokens: 8_000, safetyMargin: 2_000 } }), undefined);
	assert.deepEqual(profileConfigOf({ context: { phaseAware: false } }), { context: { phaseAware: false } });
	assert.equal(profileConfigOf({ context: { phaseAware: "true" } }), undefined);
	assert.deepEqual(profileConfigOf({ context: { compressionSoftThreshold: 0.7, compressionHardThreshold: 0.85 } }),
		{ context: { compressionSoftThreshold: 0.7, compressionHardThreshold: 0.85 } });
	assert.equal(profileConfigOf({ context: { compressionSoftThreshold: 0.9, compressionHardThreshold: 0.85 } }), undefined);
	assert.equal(profileConfigOf({ context: { compressionSoftThreshold: 0, compressionHardThreshold: 1.1 } }), undefined);
	assert.deepEqual(profileConfigOf({ context: { retrievalDepth: "L2" } }), { context: { retrievalDepth: "L2" } });
	assert.deepEqual(profileConfigOf({ context: { retrievalDepth: "L3" } }), { context: { retrievalDepth: "L3" } });
	assert.equal(profileConfigOf({ context: { retrievalDepth: "L1" } }), undefined);
});
