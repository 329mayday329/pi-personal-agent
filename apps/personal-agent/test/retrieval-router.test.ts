// Verifies retrieval depth selection for the supported task kinds.

import assert from "node:assert/strict";
import { test } from "node:test";
import { routeMemoryRetrieval } from "../src/retrieval-router.ts";

test("routes simple requests to L0 and explicit preference references to L1", () => {
	assert.deepEqual(routeMemoryRetrieval("conversation", "你好"), {
		level: "L0", reason: "unnecessary", scope: "task", candidateLimit: 0, mmrLambda: 0.5,
	});
	assert.deepEqual(routeMemoryRetrieval("conversation", "按我的偏好解释一下"), {
		level: "L1", reason: "profile_reference", scope: "task", candidateLimit: 20, mmrLambda: 1, memoryKind: "profile",
	});
	assert.equal(routeMemoryRetrieval("calendar", "明天下午三点开会").level, "L0");
	assert.equal(routeMemoryRetrieval("calendar", "按我的偏好安排").level, "L1");
	assert.equal(routeMemoryRetrieval("daily-intelligence", "").reason, "daily_interest");
});

test("retrieves Profile for implicit planning preferences and history for repeated workflows", () => {
	assert.deepEqual(routeMemoryRetrieval("conversation", "请帮我安排下一步北区云仓库存迁移工作", "synthetic-persona-001"), {
		level: "L1", reason: "profile_reference", scope: "task", candidateLimit: 20, mmrLambda: 1, memoryKind: "profile",
	});
	assert.deepEqual(routeMemoryRetrieval("conversation", "请整理下一份城市热岛对比研究进展", "synthetic-persona-011"), {
		level: "L1", reason: "profile_reference", scope: "task", candidateLimit: 20, mmrLambda: 1, memoryKind: "profile",
	});
	assert.deepEqual(routeMemoryRetrieval("conversation", "再处理一次园区节能改造排期，给我一个可复用步骤清单", "synthetic-persona-003"), {
		level: "L3", reason: "historical_reference", scope: "project", candidateLimit: 60, mmrLambda: 0.5,
	});
});

test("uses L2 by default for research and coding and L3 for historical or cross-project requests", () => {
	assert.deepEqual(routeMemoryRetrieval("repo-research", "分析缓存入口", "shortlink-main"), {
		level: "L2", reason: "task_default", scope: "task", candidateLimit: 60, mmrLambda: 0.5,
	});
	assert.deepEqual(routeMemoryRetrieval("repo-coding", "修复缓存 bug", "shortlink-main"), {
		level: "L2", reason: "task_default", scope: "task", candidateLimit: 60, mmrLambda: 0.5,
	});
	assert.deepEqual(routeMemoryRetrieval("java-research", "继续昨天的 Redis 分析", "shortlink-main"), {
		level: "L3", reason: "historical_reference", scope: "project", candidateLimit: 60, mmrLambda: 0.5,
	});
	assert.deepEqual(routeMemoryRetrieval("repo-research", "对比多个项目的实现"), {
		level: "L3", reason: "cross_project_reference", scope: "all", candidateLimit: 60, mmrLambda: 0.5,
	});
	assert.equal(routeMemoryRetrieval("conversation", "我之前保存了什么偏好").level, "L3");
});

test("lets Profile widen ordinary research retrieval while preserving explicit request routing", () => {
	assert.deepEqual(routeMemoryRetrieval("repo-research", "分析缓存入口", "shortlink-main", "L3"), {
		level: "L3", reason: "task_default", scope: "project", candidateLimit: 60, mmrLambda: 0.5,
	});
	assert.equal(routeMemoryRetrieval("repo-research", "继续昨天的缓存分析", "shortlink-main", "L2").level, "L3");
	assert.equal(routeMemoryRetrieval("conversation", "你好", undefined, "L3").level, "L0");
});
