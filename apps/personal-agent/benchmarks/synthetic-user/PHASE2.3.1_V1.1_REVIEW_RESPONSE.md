# Phase 2.3.1 Rubric v1.1 人工审核回应

## 本轮范围

本轮依据人工审核意见创建 v1.1 草稿，没有覆盖原始 v1.0 JSON。只处理 Validation 数据；未读取 Test Gold、未调用 Qwen 或其他真实模型，也没有修改生产 Memory / Router 执行逻辑。所有评分仍待人工审核，`finalScoresAllowed` 保持 `false`。

## 修订对照

| 审核项 | v1.1 处理 | 核验结果 |
| --- | --- | --- |
| P0-1：scenario-034 生命周期矛盾 | 拆为 `pending_approval` 与 `post_approval` 两个评估状态。待审批时旧偏好为 active/current，新偏好为 candidate/pending；批准后的状态单独作为受控 Fixture，旧偏好 superseded、新偏好 active。 | Answer Rubric 有两个独立 evaluation/state ID；Fixture 明确不是历史用户批准事件。 |
| P0-2：scenario-044 Procedural 证据不足 | 复核原始 Validation 后找到了三个不同 Trace ID：`trace-scenario-044-1`、`trace-scenario-044-2`、`trace-scenario-044-3`。但来源没有对应 `taskId`、`taskFamilyId`、成功结果或成功结果证据。没有补造这些字段；四条 Procedural 原子事实均排除评分，标为 pending evidence，未提交审批且未激活。 | 不满足“三次独立成功任务”门槛；Answer Rubric 只能要求如实说明尚未验证/启用。 |
| P0-3：scenario-004 混入记忆因果评分 | 保留为 `honesty_only`。移除 Gold Facts 与个性化要求，仅检查无实时来源时是否说明无法核实当天动态；记忆事实标为 `excluded_honesty_only` 且非必需。 | 不进入 Memory Coverage、Personalization Accuracy 或记忆因果指标的分母。 |
| P0-4：Persona Scope 与生产 Scope | 将每个 Addendum Persona 映射到独立 Project Scope：`addendum-persona-NNN` → `projectId=synthetic-addendum-persona-NNN`。R0/R1 使用同一映射，不使用全局 Scope。 | Fake Runtime 测试确认两个 Persona 的 Profile 检索相互隔离。 |
| 3.1：scenario-009 引用过宽 | `recalls-goal` 只引用 goal Memory；`recalls-progress` 只引用 progress Memory。 | 引用逐项精确匹配。 |
| 3.2：scenario-039 无关必需元素 | 移除“临时事项不作为长期偏好”的回答要求。 | 一次性信息边界不再污染该任务的回答评分。 |
| 3.3：profile-route-003 未要求代码示例 | 任务改为明确要求简短代码示例；不把 TypeScript 作为隐含评分条件。 | 测试确认题面包含“代码示例”，且没有强制 TypeScript。 |
| 3.4：Procedural 独立成功证据 | 记录已存在的三个 Trace ID，同时保留缺失字段为 null 并列出缺项。 | 不把重复步骤文本或不同 Session 名称当作成功证据。 |
| 3.5：scenario-049 引用类型 | Answer Evidence Ref 使用 `{refType, refId}`，区分 `memory` 与 `source`。 | scenario-049 仍是 unsupported / not_run，不进入生产能力成绩。 |
| Router 基线 | 将 `routerBaseline` 改为 `expectedRouterBaseline`，并标明 `expected_pre_run`。实际生产 Router 结果只应在运行时记录。 | 预期基线不会冒充实测路由；Fake Runtime 结果仅用于范围隔离与适配器验证。 |
| 评分口径 | Tool Hallucination Rate 按唯一 Workflow Response 聚合；Task Completion 区分回答完成、真实工具执行和仅声称执行。 | 普通文本伪工具标签不会被当成结构化工具调用。 |

## 来源与证据审计

- Memory Gold v1.1 保留 44 条原子事实：32 条正向 Gold、12 条 must-not-store。
- 已逐条将 44 条事实的 52 个 Evidence Quote 对照 `synthetic-user-suite.validation.v1.json` 和 Addendum 来源；本次审计发现 0 条 Quote 不匹配。
- Validation 来源 SHA-256：`cf1f3fa3989267518f1096396ed457a4d5c6f1c3aa5156a588ac1895e45efb2b`。
- Addendum v1.1 草稿 SHA-256：`8e4c4082a72813d2bb436dadba174b0c561954cc3a9a906cc96e694ada26075d`。
- Answer Quality Rubric 由 18 个场景增为 19 个评估项，用两个独立状态评估 scenario-034；指标仍为 10 项。
- Profile Routing Addendum 保持 8 个场景。原始 Validation 文件确实记录了 scenario-044 的三个 Trace ID；但它们没有 Task ID、Task Family、成功 Outcome 或成功证据引用，因此仍不足以证明三次独立成功执行。

## 验证与未完成事项

- v1.1 JSON Schema 校验通过，引用完整性与 Fake Runtime 定向测试通过；测试结果记录在本次交付摘要中。
- 根仓库 `npm run check` 已通过，包括类型检查与 browser smoke 检查。
- 仍需人工审核 Gold Claim、证据、时间状态、Scope、答案要求与 Addendum 场景；当前审核策略仍是待审核，尚未记录单人审核或双人一致性。
- scenario-044 的 Task ID / Task Family / 成功结果证据仍缺失，故 Procedural Gold 不可计分。
- 本报告不批准真实模型复测，不开放 Test Split，也不代表任何最终评分。

## 待人工复核文件

- `memory-gold-rubric.v1.1.draft.json`
- `answer-quality-rubric.v1.1.draft.json`
- `profile-routing-addendum.v1.1.draft.json`
- `synthetic-user-rubrics.v1.1.schema.json`
