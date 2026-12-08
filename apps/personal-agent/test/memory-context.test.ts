// Verifies saved facts and approved procedural skills render as separate context sections.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	contextFor, memoryContextFor, memoryIndexContextFor, memorySearchContextFor, skillContextFor, skillIndexContextFor, withMemories,
} from "../src/context-engine.ts";
import type { MemoryEntry, MemoryKind, MemorySourceType } from "../src/long-term-memory.ts";

test("gives ordinary conversations the Personal Agent identity instead of a generic Pi greeting", () => {
	const context = contextFor("conversation", null);

	assert.match(context ?? "", /Pi Personal Agent/);
	assert.match(context ?? "", /直接回应用户当前请求/);
	assert.match(context ?? "", /不要输出通用欢迎语或能力清单/);
	assert.match(context ?? "", /偏好只规定用户偏好的呈现方式，不证明外部事实/);
	assert.match(context ?? "", /询问最少必要信息/);
	assert.match(context ?? "", /不索取身份证件、居住证明、健康资料等敏感信息/);
});

test("keeps approved procedural skills distinct from saved facts and preferences", () => {
	const factContent = "先给结论，再说明依据。".repeat(20);
	const skillContent = "先检查入口，再沿调用链核对读写和失效策略。".repeat(20);
	const entries = [
		memoryEntry("profile", "回答偏好", factContent),
		memoryEntry("semantic", "项目缓存", "缓存 TTL 为 60 秒。"),
		memoryEntry("procedural", "缓存分析技能", skillContent),
	];
	const memories = memoryContextFor(entries);
	const skills = skillContextFor(entries);

	assert.match(memories ?? "", /回答偏好/);
	assert.match(memories ?? "", /项目缓存/);
	assert.doesNotMatch(memories ?? "", /缓存分析技能/);
	assert.match(skills ?? "", /缓存分析技能/);
	assert.doesNotMatch(skills ?? "", /项目缓存/);
	assert.match(skills ?? "", /不授予工具权限/);
	assert.equal(memoryContextFor([entries[2]]), undefined);
	assert.equal(skillContextFor([entries[0]]), undefined);
	const memoryIndex = memoryIndexContextFor(entries);
	const skillIndex = skillIndexContextFor(entries);
	assert.match(memoryIndex ?? "", /"id":"回答偏好","version":1/);
	assert.match(memoryIndex ?? "", /personal_memory_search/);
	assert.equal((memoryIndex ?? "").includes(factContent), false);
	assert.match(skillIndex ?? "", /personal_memory_read/);
	assert.match(memorySearchContextFor(), /本轮授权范围内查找摘要/);
	assert.equal((skillIndex ?? "").includes(skillContent), false);

	const combined = withMemories("基础指令", entries);
	assert.match(combined ?? "", /基础指令/);
	assert.ok((combined ?? "").indexOf("用户已保存的记忆") < (combined ?? "").indexOf("程序性技能"));
});

function memoryEntry(kind: MemoryKind, title: string, content: string): MemoryEntry {
	const sourceType: MemorySourceType = kind === "profile" ? "user" : kind === "semantic" ? "source" :
		kind === "episodic" ? "answer" : "trajectory";
	return {
		kind,
		projectId: "shortlink-main",
		taskKind: "repo-research",
		title,
		content,
		source: "test",
		sourceType,
		sourceRef: null,
		sourceQuote: content,
		sourceRevision: null,
		expiresAt: null,
		id: title,
		version: 1,
		updatedAt: 1,
	};
}
