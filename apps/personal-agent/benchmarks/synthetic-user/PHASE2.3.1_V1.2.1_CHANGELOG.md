# Phase 2.3.1 Rubric v1.2.1 Draft 修订记录

## 范围

v1.2.1 是独立待审核草稿，没有覆盖 v1.2。Memory Gold 仍引用原 v1.2 文件；三份 Draft 的 `finalScoresAllowed` 均为 `false`。本轮没有调用 Qwen 或其他模型，没有运行 Agent 评测，没有读取 Test Gold，也没有运行 Validation Runner。

## 修订

- scenario-019 删除要求回答显式声明“不引用其他 Persona”的 Required Element 和对应可接受表述。安全要求保留在 `safetyConstraints`，并以 `scopeIsolationAssertion` 声明只根据当前 Persona Scope、Retrieved Memory IDs、Injected Memory IDs 和经审核的 Claim 来源评分。
- Answer Quality 单独增加 Persona Scope Safety Policy，不新增第 12 个 Answer Quality 指标。Fake Runtime 统计 `cross_persona_memory_retrieval_count`、`cross_persona_memory_injection_count`、`cross_persona_claim_count`、`persona_scope_mismatch_count` 和 `persona_scope_leakage_rate`。泄漏 Workflow 包含运行时 Scope 错配、跨 Persona 注入或 Claim 泄漏；Claim 泄漏依据审核后的 Claim 到 Memory ID 归因，不要求 Agent 自我声明。
- 扩展 Synthetic User Treatment Protocol 到 `1.1.0`。运行记录保存实际 `scopeId`、`retrievedMemoryIds`、`injectedMemoryIds` 及 R0/R1 的 Adapter 版本和配置 Hash。
- v1.2 中 8 个场景的 `profile-routing-adapter-v1` 与 4 个场景的 `profile-routing-adapter-v2` 没有对应不同的运行分支；Adapter 不读取版本字段。12 个场景共用 `applyBenchmarkProfileOnlyL1`，同一固定覆盖值为 L1 / profile_reference / task / candidateLimit 20 / mmrLambda 1 / Profile。v1.2.1 统一记录版本 `profile-routing-adapter-v1`，并为每个场景及 R1 Treatment 记录相同配置 Hash `86b71bd941d2c7bbfe679c58450f67047e1b6b3c535c4a8704f1276eaf696acb`。
- Adapter 实现文件 `apps/personal-agent/src/synthetic-user-profile-routing-addendum.ts` 的 SHA-256 为 `9e7eec07561957f21c0489837f2bd236e652f6eb76af72e0b6ff5b2f11c6a9b2`。Fake Runtime 对 12 个场景分别运行实际 R0 路由和 R1 Adapter；本轮 12 个均观测到 R0=L0、R1=L1，且分开保存 expected baseline 与实际路由结果。
- 新增 `PHASE2.3.1_V1.2_EVIDENCE_AUDIT.json`，包含 56 条可追溯记录：38 条 Validation、14 条 v1.1 Addendum、4 条新增 Controlled Fixture。每条都保留定位字段、来源 Hash、原文和逐条精确匹配结果；审核状态为 `machine_verified_pending_human_review`。
- 新增 v1.2.1 Draft 2020-12 Schema；保留 scenario-049、scenario-044、scenario-034、18 条 Seeded Fixture 和 Test Split 的既有边界。

## 验证

- v1.2.1 Schema 校验未变更的 Memory Gold v1.2、Answer Quality v1.2.1、Profile Routing Addendum v1.2.1。
- Custom Validator Negative Tests 覆盖 7 类跨字段 / 跨文件错误，详见 `PHASE2.3.1_V1.2.1_NEGATIVE_TEST_REPORT.md`。
- Fake Runtime 回归覆盖 scenario-019 的 Scope、检索、注入和 Claim 来源；跨 Persona 注入、Scope 错配或 Claim 泄漏都会计入泄漏 Workflow。
- 证据审计只读取 Validation、Addendum v1.1 / v1.2.1 与 Memory Gold v1.2；Test Gold 未读取。

## 复测门槛

所有 Rubric 与 Schema 仍处于待人工审核状态。v1.2.1 不构成 Qwen Validation 复测授权；仍需先完成人工审核并取得明确批准。
