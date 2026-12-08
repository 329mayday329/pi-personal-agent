# Phase 2.3 记忆质量优化报告

## 状态

**Blocked：真实模型 Train 未完成，Validation 未运行。**

Phase 2.3 运行前核对到模型配置仍为 `xinqiaoai/qwen4`、`openai-completions`、`xinqiaoai.xyz:15808`、128,000 Context、reasoning 开启，Pi Runtime 1.6.0。该 Host 不属于 localhost 或私有局域网。最小合成请求被服务端以 HTTP 401 拒绝，错误为“无效的令牌”。用户提供新的 Qwen 凭证并更新 Pi 配置后，同一最小请求仍被 401 拒绝。Benchmark 运行因此中止，没有生成完整 Train 结果；失败进程中的内存中间数据没有可复核工件，不纳入指标。未记录、显示或提交任何凭证。

## Phase 2.2 基线

下表来自 Phase 2.2 已保存的 Validation，不代表 Phase 2.3 成绩。

| 指标 | Phase 2.2 |
| --- | ---: |
| Raw Claim Precision / Recall / F1 | 88.9% / 80.0% / 84.2% |
| Candidate Precision / Recall / F1 | 85.7% / 60.0% / 70.6% |
| Quote 原文真实性 | 8/8 |
| 完整 Claim 受 Quote 支持 | 7/8 |
| MustNotStore 误收 | 0/10 |
| Procedural 独立任务晋升门槛 | 正确阻止，至少 3 次 |
| M0 / M1 / M2 Gold Fact Match | 1/10、4/10、7/10 |
| M0 / M1 / M2 Required Elements | 4/10、4/10、6/10 |
| R0 / R1 配对 | 2 个场景，样本不足 |

## 本阶段代码与回归

- 提取 Prompt 明确区分已完成的阶段结果与未完成计划，要求每个 Claim 的关键事实由同一 Quote 完整支持；候选上限仍为 3。
- 新增同模型辅助 Claim Support Review：支持、部分支持、拒绝和含糊结果均保留审核过程；部分支持时必须复核缩窄后的 Claim。它不是独立 Ground Truth。
- Profile 更新通过 Quote 建立旧偏好关联。审批前旧版本保持有效；审批后复用 `LongTermMemory.update()` 生成可追溯 Revision。找不到唯一旧 Profile 时不自动新增冲突版本。
- 对话上下文限制无来源的地点、时间、数量、路线、无障碍和操作细节，并要求只收集完成任务必需的信息。
- Validation 的 R0/R1 范围根据受支持场景的 Gold Profile 与任务目标动态筛选。M0 不注入记忆候选；生产 Retrieval Router 默认值未改。
- scenario-009、scenario-029、scenario-034、Claim 支持、待审批更新、Revision 与 Procedural 门槛的 Fake Runtime/单元回归共 14 项通过。

## 本阶段真实评测结果

| 指标 | Phase 2.3 结果 |
| --- | --- |
| Train | 未完成；Qwen 接口返回 HTTP 401，配置凭证被拒绝 |
| Candidate Precision / Recall / F1 | 未评测 |
| Quote Validity / Full Claim Support | 未评测 |
| scenario-009 / 029 / 034 真实模型修复 | 未评测；仅 Fake Runtime 回归通过 |
| Procedural 门槛 | 代码与回归保持至少 3 次独立成功；真实提取未评测 |
| M0 / M1 / M2 | 未评测 |
| R0 / R1 | 未运行；真实模型 Validation 未运行 |
| Unsupported Detail / Sensitive Ask | 未评测 |
| 模型 Token、延迟、费用 | 不可用；未将费用记为 0 |
| Test Split | 未运行、未用于调参 |

Phase 2.3 Validation 尚未冻结和运行。当前没有依据声称记忆质量或下游回答获得真实模型提升。恢复评测前需在 Pi 配置中更新该 Qwen Endpoint 的有效凭证，然后重新执行 Train；Train 完成并冻结版本后，再按计划运行一次 Validation。

## 验证

- `npm run check`：通过。
- 相关 Node 测试：14/14 通过。
- `git diff --check`：通过。
- 完整模型评测：因 HTTP 401 中止；没有调用 Test Split。
