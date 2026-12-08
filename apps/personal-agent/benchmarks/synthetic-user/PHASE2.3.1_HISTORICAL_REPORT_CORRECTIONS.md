# Phase 2.3.1 历史报告口径修订说明

本文件只补充历史统计口径，不改写 Phase 2.2 / Phase 2.3 报告或原始运行结果。

## 旧 Pilot

`local-model-validation-results.v1.json` 的 `runs` 数组有 31 行：27 条普通 M0/M1/M2 Workflow Run（每组 9 条）和 4 条 R0/R1 Profile 对照记录（每组 2 条）。文件另有 4 条 `retrievalComparisons` 配对摘要；摘要不是额外运行行，也不是额外模型调用。

因此，旧 Pilot 应写为：

- 普通 Workflow Run：27 条。
- R0/R1 对照记录：4 条。
- `runs` 记录行：31 条。
- Retrieval Comparison 配对摘要：4 条。
- 主账 Provider Usage Event：52 个。
- Memory Capture 补充摘要：9 个 Usage Event、12,572 Tokens；该汇总不属于上述 52 个主账事件，独立列示。

## Phase 2.3

`phase2.3-validation-results.v1.json` 是另一批独立实验：9 个 Validation Scenario、28 次 Memory Capture、41 条 Workflow Run（M0/M1/M2 各 9 条，R0/R1 各 7 条），顶层 `modelCalls` 有 95 个 Model Call / Usage Event。

Phase 2.3 的唯一 Usage 总账是顶层 `modelCalls`。`workflowRuns[].modelCalls` 是嵌套关联记录，只核对是否能逐条匹配，不加入调用或 Token 总数。

两批文件来自不同运行批次、不同 Schema。不得把旧 Pilot 的 52 个事件与 Phase 2.3 的 95 个事件合并为一个成绩。两批 Token Total 与 Input + Output 的差额均标记为 `usage_breakdown_unresolved`；源记录没有可还原的缓存读写分项。两批成本字段都不可用，不记为零。旧 Pilot 没有 Model Call 级稳定键，账本保留源数组位置且不执行去重。

## Phase 2.3.1 实施状态

以上历史数字和原始结果文件未修改。新增 Accounting Ledger 将两种 Schema 分开解析；新增 M/R 处理协议和 Fake Runtime 回归用于后续复测准备，不回填或重算历史实验成绩。人工 Rubric 审核及用户批准前，不执行新的模型 Validation。
