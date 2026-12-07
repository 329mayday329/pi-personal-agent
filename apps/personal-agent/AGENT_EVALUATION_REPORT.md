# Agent 评测阶段报告

状态：阶段性报告。未运行的评测明确标为“未测量”；本报告不代表 Agent 已通过端到端评测。

## 1. 评测目标与范围

本阶段完成 Repository Research Benchmark v1 的质量复核与报告一致性修正：目标数量降为警告、结构和泄漏条件仍为硬错误，增加按任务族和评分规则统计的分布报告，并复核固定源码证据。此前还运行了不调用模型的 Memory 与 Context 合成微基准。

真实仓库任务集与源码快照已通过数据预检；这不等于 Agent 已完成真实模型评测。Repository Research Runner 直接使用 Benchmark Runtime，不经过生产 `createWorkflow`。因此当前结果不能证明生产 Memory、Context、Planning、Harness Profile、Evolution、Gateway 或 Worker 的端到端效果。

## 2. 被测代码与环境

- Benchmark 质量报告：Phase 2.2，数据集版本 `agent-task-repository-suite` v1.0.0。
- 报告日期：2026-12-07（北京时间）。
- Node.js：v24.14.1；Windows 10.0.19045；x64。
- CPU：AMD Ryzen 5 7500F，12 个逻辑处理器。
- Memory 与 Context 基准均为单并发，预热 5 次、采样 50 次。
- 模型调用：0；真实模型评测未运行。仓库源码指纹已固定并通过快照预检，具体值见 [Benchmark v1 质量报告](benchmarks/agent-task-repository-suite.v1.report.md)。

## 3. Benchmark 任务集与划分

v1 数据集包含 100 条提示，两个项目各 50 条；Train / Validation / Test 分别为 60 / 20 / 20。统计口径为 50 个项目内任务单元、50 条独立评分规则、25 个跨项目任务族，每类任务各 20 条提示。共有 246 条事实标注和 398 条证据引用。

每个项目的固定源码 Commit 与 SHA-256 已通过快照预检。数量目标已改为警告；当前没有总量、项目、划分、类别或任务族数量警告。难度分布有两条警告：Basic 为 0、Advanced 占 80%。Test 的 20 条提示归并后只有 10 个项目内任务单元和 5 个跨项目任务族，不能作为 20 个独立样本解释。完整分布、证据结果和限制见 [Benchmark v1 质量报告](benchmarks/agent-task-repository-suite.v1.report.md)。

## 4. 复现命令

```powershell
npm run benchmark:memory --workspace=@pi/personal-agent -- 1000,10000,50000 50
npm run benchmark:context --workspace=@pi/personal-agent -- 1 50
```

本次原始 JSON 保存在本机忽略目录：

- `.artifacts/evaluations/memory-microbenchmark-2026-12-06.json`
- `.artifacts/evaluations/context-microbenchmark-2026-12-06.json`

这两个原始文件不纳入 Git。它们可以用上述命令重新生成；时间和 Token 估算会因运行环境而变化。

## 5. Repository Research Baseline

真实仓库 Agent Baseline：未测量。本阶段只验证数据集和源码快照，没有启动 Pi 模型评测。Runner 输出可包含答案、Token / 费用、延迟、工具统计和客观评分，但目前没有真实模型运行结果。

Runner 的 `harnessVariant` 为 `baseline`、`profileVersion` 为 `null`，且使用 Pi Provider 默认生成参数。它只作为 Repository Research 外部基线，不代表生产 Harness 基线。

## 6. 人工质量复核

真实模型答案的盲审未测量；因此没有 Reasoning Quality 或 Instruction Following 人工分数。数据集的源码证据复核已完成：199/199 个唯一事实/证据锚点通过一名审阅者复核，其中 Test 为 58/58 并已冻结。没有第二名独立审阅者；这项证据复核不代表模型答案盲审，也不能替代答案质量人工评分。自动客观分不能替代这两项判断。

## 7. Memory 与 Context 微基准

### Memory

配置：1k / 10k / 50k 条合成记忆；FTS 检索，无语义向量检索和重排器；质量集只有 3 个合成查询。下表为未命中检索 P95，单位毫秒：

| 合成记忆数 | L1 | L2 | L3 |
| ---: | ---: | ---: | ---: |
| 1,000 | 0.948 | 1.307 | 2.206 |
| 10,000 | 2.571 | 2.386 | 7.401 |
| 50,000 | 11.524 | 4.807 | 35.068 |

50k 数据下命中 P95：L1 0.148 ms、L2 0.139 ms、L3 0.306 ms。50k 未命中质量指标（K=6）为：L1 Precision 1.000 / Recall 0.009，L2 为 1.000 / 0.009，L3 为 1.000 / 0.009，MRR 均为 1.000。1k 时 L1 Precision / Recall 为 0.556 / 0.249，L2 和 L3 为 1.000 / 0.451。

这些质量值来自 3 个合成查询，且相关记忆数量随数据库规模变化；低 Recall 反映此合成数据和检索设置下的覆盖情况，不能外推到真实任务。所有已测场景均达到当前配置的 P95 目标。

### Context

配置：Context Scale 1；Planning、Execution、Testing、Review、Final 五个阶段；固定与阶段化两种策略；aggressive、default、conservative 三档压缩；每组 50 次。没有模型调用。

| 策略 | 组装 P50 范围 | 组装 P95 范围 | 块相关性 Precision | 块相关性 Recall | 选中 Token 估算范围 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 固定上下文 | 0.563–0.648 ms | 0.708–1.119 ms | 0.538 | 1.000 | 9,485–9,835 |
| 阶段化上下文 | 0.122–0.244 ms | 0.158–0.462 ms | 1.000 | 1.000 | 1,813–4,973 |

质量指标只表示合成 Context Block 标签相关性，不验证块内证据是否完整，也不评估模型答案质量。该结果不能直接证明阶段化上下文提升真实任务成功率。

## 8. Harness 集成与模块消融

H1–H5 的隔离执行器已实现：H0 复用 Repository Research Runner，H1–H5 调用生产 `createWorkflow`。每个任务和实验组使用独立内存、会话、轨迹与 Profile；每份项目版本的只读源码快照在单次评测中只物化一次，并由各组复用。Mock 集成测试验证了记忆开关、Adaptive Planner / Subagent / Reviewer 调用，以及固定只读工具权限、每题 24 次工具预算和并行度上限。真实模型 H0–H5 对照尚未执行。

执行器目前仅接受 `repo-research` 任务，不把跨会话记忆类别混入仓库研究对照；后续应使用独立 Memory Evaluation Suite。当前冻结 Test 集只有 5 个跨项目任务族，后续对照需以任务族聚合并谨慎解释类别结果。

## 9. 异步执行、恢复与安全可靠性

本阶段没有运行 Worker 故障注入、重启恢复、重复副作用、审批绕过或并发压测。相关成功率和延迟均未测量。安全项应继续通过 Mock 或隔离环境验证。

## 10. Harness Evolution 对照

Baseline / Candidate 配对实验：未测量。没有从经人工审核的轨迹生成候选策略，也没有在 Validation 与冻结后的 Test 集上比较候选效果。本阶段不宣称强化学习或自进化有效。

## 11. Token、费用、延迟与工具调用

本阶段 Memory 和 Context 微基准的模型调用次数为 0，因此模型 Token 和费用为 0；这是“未调用模型”，不是模型成本效率结果。微基准耗时及记忆检索数据见上文和原始 JSON。真实任务的答案、模型 Token、费用、工具调用及延迟均未测量。

## 12. 验证结果、失败项与限制

- `benchmark:tasks:validate`：通过。100 条提示、两个固定源码快照、提交与 SHA-256 指纹及源码证据锚点均校验通过；输出两条难度警告，没有硬错误。
- `benchmark:tasks:quality`：通过。Test 复核状态为 `frozen`；199/199 个唯一证据记录通过；完整提示重复 0、跨划分相似度告警 0、任务族泄漏 0、硬错误 0。
- `node --test test/agent-task-repository-suite.test.ts`：7 项通过；`node --test test/agent-task-quality-audit.test.ts`：9 项通过；`node --test test/agent-task-evaluator.test.ts`：2 项通过。以上使用离线数据或 Mock，不调用模型。
- `npm run check`：通过，包括 TypeScript、依赖与入口检查、安装锁检查和 browser smoke。npm 输出既有的 `min-release-age-exclude` 未知配置提示，不影响检查退出码。
- Pi / Provider Smoke Test、真实 Train / Validation / Test、模型答案盲审、Harness 消融、可靠性与 Evolution 对照均未测量。

自动评分使用登记的可接受短语进行词面匹配，无法判断所有语义等价表述、推理完整性或引用是否真正支撑结论；分数适用于可复现筛查，不是完整质量判断。下一步可以在冻结 Test 集上设计真实模型评测协议，并增加 Basic 难度覆盖、第二审阅者复核及评分器语义校准。启动真实模型任务前，应明确 Provider、模型、任务数、重复次数和费用估算。
