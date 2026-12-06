# Agent 评测阶段报告

状态：阶段性报告。未运行的评测明确标为“未测量”；本报告不代表 Agent 已通过端到端评测。

## 1. 评测目标与范围

本阶段完善了 Repository Research Benchmark 的任务集校验、只读源码快照预检、离线客观评分和分组统计，并运行了 Memory 与 Context 合成微基准。微基准不调用模型。

Repository Research Runner 直接使用 Benchmark Runtime，不经过生产 `createWorkflow`。因此当前结果不能证明生产 Memory、Context、Planning、Harness Profile、Evolution、Gateway 或 Worker 的端到端效果。

## 2. 被测代码与环境

- Benchmark 代码版本：`81195bc55c3b8031960f53ee6d639404c97a3678`。
- 评测日期：2026-12-06（北京时间）。
- Node.js：v24.14.1；Windows 10.0.19045；x64。
- CPU：AMD Ryzen 5 7500F，12 个逻辑处理器。
- Memory 与 Context 基准均为单并发，预热 5 次、采样 50 次。
- 模型、Pi 版本、仓库源码指纹：未测量；本阶段没有模型调用或真实源码评测。

## 3. Benchmark 任务集与划分

计划中的真实仓库集目标为 100 道任务，覆盖 `shortlink-main` 和 `aftersale-flow-agent`，按 Train / Validation / Test 划分。但当前工作区没有 `apps/personal-agent/benchmarks/agent-task-repository-suite.v1.json`，也没有提供两个只读源码目录。

真实任务总数、项目与类别分布、295 条标准事实、817 条证据标注和源码指纹均未通过预检，不能作为本次实测数据。校验器和只读快照加载器已有实现，等待任务集及原始源码快照后再执行。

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

真实仓库 Baseline：未测量。任务集文件和源码目录缺失，Pi 模型评测也未启动。当前 Runner 输出可包含答案、Token / 费用、延迟、工具统计和客观评分，但这些数据尚无本阶段真实模型运行结果。

Runner 的 `harnessVariant` 为 `baseline`、`profileVersion` 为 `null`，且使用 Pi Provider 默认生成参数。它只作为 Repository Research 外部基线，不代表生产 Harness 基线。

## 6. 人工质量复核

未测量。没有真实模型答案供盲审，也没有 Reasoning Quality 或 Instruction Following 人工分数。自动客观分不能替代这两项人工判断。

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

H1–H5 的隔离执行器已实现：H0 复用 Repository Research Runner，H1–H5 调用生产 `createWorkflow`。每个任务和实验组使用独立内存、会话、轨迹与 Profile；每份项目版本的只读源码快照在单次评测中只物化一次，并由各组复用。Mock 集成测试验证了记忆开关、Adaptive Planner / Subagent / Reviewer 调用，以及固定只读工具权限、每题 24 次工具预算和并行度上限。

真实模型 H0–H5 对照结果：未测量。当前工作区缺少真实任务集和两个源码目录。执行器目前仅接受 `repo-research` 任务，不把跨会话记忆类别混入仓库研究对照；后续应使用独立 Memory Evaluation Suite。

## 9. 异步执行、恢复与安全可靠性

本阶段没有运行 Worker 故障注入、重启恢复、重复副作用、审批绕过或并发压测。相关成功率和延迟均未测量。安全项应继续通过 Mock 或隔离环境验证。

## 10. Harness Evolution 对照

Baseline / Candidate 配对实验：未测量。没有从经人工审核的轨迹生成候选策略，也没有在 Validation 与冻结后的 Test 集上比较候选效果。本阶段不宣称强化学习或自进化有效。

## 11. Token、费用、延迟与工具调用

本阶段 Memory 和 Context 微基准的模型调用次数为 0，因此模型 Token 和费用为 0；这是“未调用模型”，不是模型成本效率结果。微基准耗时及记忆检索数据见上文和原始 JSON。真实任务的答案、模型 Token、费用、工具调用及延迟均未测量。

## 12. 验证结果、失败项与限制

- `node --test test/agent-task-harness-execution.test.ts test/agent-task-execution.test.ts test/agent-task-evaluator.test.ts`：6 项通过，0 项失败；使用 Mock Runtime。
- `npm run check`：TypeScript 等前置检查完成；最终 `check:browser-smoke` 因当前环境拒绝访问父目录而失败，日志为 `Cannot read directory "..": Access is denied`，随后无法解析 `scripts/browser-smoke-entry.ts`。
- 真实任务预检未运行：任务集 JSON 和两份源码目录当前不可用。
- Pi / Provider Smoke Test、真实 Train / Validation / Test、人工复核、Harness 消融、可靠性与 Evolution 对照均未测量。

下一步需要准备任务集对应版本的两个只读源码目录，并通过无模型预检。启动任何真实模型任务前，先明确 Provider、模型、任务数、重复次数和费用估算，再确认执行。之后按计划实现并验证生产 `createWorkflow` 的隔离评测接入。
