# Phase 2.3 记忆质量优化报告

## 状态

**Train 需重跑：认证探测已成功，Train 结果在落盘前因运行器路径错误丢失；Validation 未运行。**

Phase 2.3 运行前核对到模型配置为 `xinqiaoai/qwen4`、`openai-completions`、`xinqiaoai.xyz:15808`、128,000 Context、reasoning 开启，Pi Runtime 1.6.0。该 Host 不属于 localhost 或私有局域网。凭证更新后的最小合成请求先返回 HTTP 401，后续重试返回 `OK`。Train 的模型调用与 Workflow 循环完成，但结果汇总时运行器按错误工作目录读取源码指纹，触发 `ENOENT`；进程内结果没有落盘，无法评测或恢复。源码路径已修正并通过完整检查，需重新运行 Train。未记录、显示或提交任何凭证。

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
| Train | 已执行模型调用，但结果未落盘；需在修复路径后重跑 |
| Candidate Precision / Recall / F1 | 未评测 |
| Quote Validity / Full Claim Support | 未评测 |
| scenario-009 / 029 / 034 真实模型修复 | 未评测；仅 Fake Runtime 回归通过 |
| Procedural 门槛 | 代码与回归保持至少 3 次独立成功；真实提取未评测 |
| M0 / M1 / M2 | 未评测 |
| R0 / R1 | 未运行；真实模型 Validation 未运行 |
| Unsupported Detail / Sensitive Ask | 未评测 |
| 模型 Token、延迟、费用 | 不可用；未将费用记为 0 |
| Test Split | 未运行、未用于调参 |

Phase 2.3 Validation 尚未冻结和运行。当前没有依据声称记忆质量或下游回答获得真实模型提升。先重新执行 Train 并检查完整产物，再冻结版本，最后按计划运行一次 Validation。

## 验证

- `npm run check`：通过。
- 相关 Node 测试：14/14 通过。
- `git diff --check`：通过。
- 完整模型评测：Train 需重跑；没有调用 Test Split。
