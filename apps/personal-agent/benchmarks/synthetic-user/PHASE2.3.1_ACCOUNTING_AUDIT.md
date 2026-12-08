# Phase 2.3.1 用量与运行记录审计（草稿）

状态：历史数据口径审计完成；Accounting Parser 与一致性回归已实现。未执行真实模型复测。

## 审计范围

本轮只检查现有记录、脚本和运行器，不改业务代码、不调用 Qwen、不运行 Agent 评测。没有查看或解析 Test 集的 Gold 内容。

| 文件 | SHA-256 | 字节数 | 本轮用途 |
| --- | --- | ---: | --- |
| `phase2.3-validation-results.v1.json` | `88ea6f5a7f5cf4ac0e82ee69f5383458768da85ea7c7002f8b0e2262da668ac9` | 551,487 | Phase 2.3 的 41 条工作流 / 95 个用量事件记录 |
| `local-model-validation-results.v1.json` | `d42b7e001297d57ea6f6308ff5b82faf48cf77f726f644d67dc42c4d997c7722` | 290,324 | 较早一批 31 条运行行 / 52 个用量事件记录 |
| `local-model-extraction-review.v1.json` | `9741787f8720bec74e527ba742f23a5eb91df14cdb84b6982965ccb514defb65` | 43,490 | 早期记忆提取复核摘要 |
| `local-model-answer-review.v1.json` | `413d09ae2de4addb238bad488353666fa841d5f4e650e398a134dea49e77d51e` | 48,760 | 早期答案人工评分记录 |
| `local-model-smoke.v2.json` | `efab508e92e14c25f56ba746330b87e41787d834a00961b050a5759f3b8b6432` | 9,531 | 本地模型 Smoke 运行记录 |
| `phase2.2-fake-runtime-results.v1.json` | `2f2806bc34540d4210ee535d20e4a2f35ca9f3a070b1a1eae6ab54135cc9c5d0` | 155,161 | Fake Runtime 工作流记录 |
| `synthetic-user-suite.v1.json` | `beae6f9dec2125b41435526c0287a54a8fc8ec92fe828018c86f8b13fb2fc222` | 273,279 | 当前套件字节指纹；仅计算哈希，未解析 Test Gold |

## 先解决结果文件口径

附件把 `local-model-validation-results.v1.json` 描述为 9 个场景、28 个记忆采集轮次、41 个工作流、95 个模型调用。实际文件结构与这些数字不符：它有 `runs`、`retrievalComparisons`、`totals` 字段，`runs` 为 31 行，模型用量事件为 52 个。

| 记录 | 旧 `local-model-validation-results.v1.json` | 新 `phase2.3-validation-results.v1.json` |
| --- | ---: | ---: |
| 场景 | 文件摘要未提供对应的 9 场景计数 | 9 |
| Memory Capture | 不适用此旧记录口径 | 28 |
| 普通 M0/M1/M2 工作流 | 27（每组 9） | 27（每组 9） |
| R0/R1 Profile 对照行 | 旧 `runs` 中 4 行（每组 2），`totals` 单列为 Retrieval Comparison | 14（每组 7） |
| 普通 M0/M1/M2 工作流数 | `totals.completedWorkflowRuns` 为 27 | 27 |
| 运行行 / 工作流记录数组 | `runs` 31 行（27 条 M 组 + 4 条 R 组）；另有 4 条 `retrievalComparisons` 配对记录 | `workflowRuns` 41 条 |
| 模型调用 / 用量事件 | 52 | 95 |

因此，旧的 `LOCAL_MODEL_PILOT_REPORT.md` 所写 31/52 在旧 JSON 中能找到对应数字，但“31 次 Workflow”把 27 条普通工作流和 4 条 Profile 对照行合并称作 Workflow。旧 JSON 还用 `retrievalComparisons` 保存 4 条配对摘要；它们不是额外的模型调用。后续文档应把普通 Workflow 数报告为 27、Profile 对照数报告为 4、`runs` 记录行数报告为 31。41/95 属于独立的 Phase 2.3 验证产物，不能用它覆盖旧运行文件的账目，也不能把两批记录合并成一个总数。后续账本应分别保留两种来源，并以 `phase2.3-validation-results.v1.json` 作为 41/95 Phase 2.3 批次的权威源。

## Phase 2.3 批次账目

来自 `phase2.3-validation-results.v1.json`：

- 9 个 Validation 场景；28 次 Memory Capture；41 条工作流：M0 9、M1 9、M2 9、R0 7、R1 7，均为 completed。
- 顶层模型调用记录 95 条，按阶段为 `memory_capture` 28、`workflow` 41、`claim_support_review` 26；95 条均有 usage，未记录失败调用。
- Token 汇总：input 73,285，output 37,264，total 114,372。input + output = 110,549，与 total 相差 3,823。
- 分阶段：`memory_capture` 28,528 input / 14,378 output / 42,906 total；`workflow` 25,916 / 14,217 / 43,956；`claim_support_review` 18,841 / 8,669 / 27,510。
- 原始产物没有可用成本数值，成本应标记为 unavailable，不能写成零成本。
- 69 个不同 `traceId` 中有 13 组重复 traceId，共涉及 39 条调用行（重复超额 26 行）。以 `traceId + stage + startedAt` 组成的键没有重复。traceId 会被多个调用/阶段复用，不能单独用作去重键。
- 41 个 workflow 的嵌套调用与顶层 workflow 调用逐条匹配。报告统计模型调用时只能数顶层 `modelCalls`；不要再把嵌套 `workflowRuns[].modelCalls` 加一次。

Pi AI 的 OpenAI-compatible usage 归一化类型含 cacheRead / cacheWrite；归一化 `totalTokens` 会纳入这些缓存 token。当前 Phase 2.3 持久化摘要只保留 input、output、total，没有分别保存 cacheRead 和 cacheWrite。3,823 可解释为 total 与 input/output 的差额，但无法从现有 Phase 2.3 记录拆分读缓存和写缓存，因此账本必须标记 `usage_breakdown_unresolved`，不应伪造精确分项。

## 工具调用与伪调用文本

对 41 条唯一 workflow 回复按每条回复一次计数：

| 回复中的标记 | 回复数 |
| --- | ---: |
| `<tool_call>` | 16 |
| `<tool_use>` | 1 |
| `<tool_code>` | 1 |
| `<personal_memory_read>` | 1 |
| 至少出现以上一种标记 | 19 / 41（46.3%） |

这些是普通回复文本中的标记，不是结构化工具调用记录。Phase 2.3 原始结果没有对应的实际工具执行 / 工具结果字段，所以不能将其记成真实工具调用，也不能计算工具执行成功率。当前报告可将 19/41 作为伪调用文本发生率；真正工具调用率和执行成功率应标为未测量 / 不适用。

## R0 / R1 Profile 路由对照

| 组 | L0 | L1 | L3 | 总数 |
| --- | ---: | ---: | ---: | ---: |
| R0 | 2 | 3 | 2 | 7 |
| R1 | 0 | 5 | 2 | 7 |

场景配对中有两对由 R0 的 L0 变为 R1 的 L1（scenario-024、scenario-034）；另五对路由等级相同。R1 当前通过在查询前缀加入 `Profile preference` 再检索 Profile Memory 实现，并非显式强制设为 L1 的路由处理。后续因果实验只能把两对实际发生等级变化的配对计入“策略处理改变”；其余配对只能检验同等级下的 Profile 检索效果。

## 运行器与账本实现的审计结论

- `synthetic-user-phase23-runner.ts` 先调用 `loadSyntheticUserSuite(options.suitePath)`，之后才筛选 split。CLI 使用单一 `synthetic-user-suite.v1.json` 路径。因此即使只跑 Validation，当前流程仍会读取并解析完整套件；尚未实现物理隔离的 split 文件。
- Runner 默认未传 `tools` 给 Pi Runtime。Pi 的 `--no-tools` 会关闭有效的内建与扩展工具。但 `pi-tools.mjs` 在扩展加载时仍注册应用工具定义；现有 Phase 2.3 结果没有记录模型实际可见工具清单或注册计数。后续若验收要求严格证明“零工具注册”，需要一个只采集 usage、不注册应用工具的 Benchmark 专用扩展，并保存有效工具清单。
- 现有验证评估器的 `phraseCoverage()` 只使用 `reply.includes(acceptedPhrase)`。它测量字面短语命中，不能作为语义事实匹配率或答案质量分数。
- Runner 的当前版本指纹只覆盖若干生产模块，没有覆盖 runner、Pi Runtime 和评测定义；后续复现实验需把完整 benchmark harness 版本纳入记录。

## 后续账本建议

1. 用明确的 `artifactFamily` / schema version 区分旧 Pilot 与 Phase 2.3 Validation；分别输出每批总数，禁止跨批次默默合并。
2. 以顶层调用记录为唯一账本，键至少包含 `traceId`、`stage`、`startedAt`；usage event 再加序号。
3. 分开报告 workflow 数、capture 数、review 调用数、model call 数和 provider usage event 数。
4. 报告输入、输出、total、缓存差额、成本可用性及未解决字段；未知值使用 unavailable / unresolved，不填零。
5. 把伪工具调用文本、结构化工具调用、工具执行结果分别统计。

## Accounting Parser 实施结果

`npm run benchmark:synthetic-user:accounting --workspace=@pi/personal-agent` 已生成 `phase2.3.1-accounting.v1.json`。该账本保留 `legacy-pilot-v1` 与 `phase2.3-validation-v1` 两个独立 Artifact Family。

- 旧 Pilot：31 条 `runs` 记录行、27 条普通 Workflow、4 条 Profile 对照、4 条 Comparison Summary、52 个主账 Usage Event。31 条嵌套调用记录与 52 个 provider usage event 分开列数。
- 旧 Pilot 的 extraction summary 另外记录 9 个 Memory Capture Usage Event / 12,572 Tokens。因其仅为补充汇总、不属于上述 52 个 Workflow 主账事件，Ledger 单独保存并标记 `includedInPrimaryUsageTotals=false`。
- Phase 2.3：9 个 Scenario、28 次 Capture、41 条 Workflow（27 条 M 组 + 14 条 R 组）、95 个顶层 Model Call / Usage Event。
- Phase 2.3 的 41 条嵌套 Workflow Model Call 全部匹配顶层记录。13 组复用 Trace ID 涉及 39 行；`traceId + stage + startedAt` 没有重复。
- Usage 差额 3,823 在 Ledger 中标记为 `usage_breakdown_unresolved` 并保留 `totalMinusInputOutput`；源文件没有缓存读写分项。成本均为 unavailable。
- 旧 Pilot 没有 Model Call 级 traceId / stage 键；账本保留冻结数组位置作为来源定位，不执行去重，并将 stable-key 冲突数标为不适用。

回归测试覆盖上述两种 Schema、分组与 Token 口径、嵌套调用关联及稳定键冲突停止条件。历史补充说明见 [PHASE2.3.1_HISTORICAL_REPORT_CORRECTIONS.md](PHASE2.3.1_HISTORICAL_REPORT_CORRECTIONS.md)。

## 已确认的账本口径

旧 Pilot 与 Phase 2.3 使用独立 Schema Parser、字段映射和统计结果；两批数据不合并。Phase 2.3 的 41/95 以 `phase2.3-validation-results.v1.json` 顶层调用记录为准。该口径已写入 Ledger、Consistency Tests 和历史报告修订说明。

## Phase 2.3.1 实施状态

本阶段新增的 R0/R1 与 M0/M1/M2 实验协议只定义后续验证的处理条件；没有重跑历史数据、调用模型或改变上述历史账目。处理条件与 Fake Runtime 的本地验证结果见 [PHASE2.3.1_BENCHMARK_VALIDITY_REPORT.md](PHASE2.3.1_BENCHMARK_VALIDITY_REPORT.md) 和 [PHASE2.3.1_FAKE_RUNTIME_REPORT.md](PHASE2.3.1_FAKE_RUNTIME_REPORT.md)。Rubric 仍待人工审核，因此没有产生新的模型成绩。
