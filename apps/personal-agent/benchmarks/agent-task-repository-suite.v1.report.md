# Agent Task Repository Suite v1 质量报告

日期：2026-12-07
数据集：`agent-task-repository-suite`，版本 `1.0.0`

## 数据规模与划分

| 项目 | Train | Validation | Test | 总计 |
| --- | ---: | ---: | ---: | ---: |
| shortlink-main | 30 | 10 | 10 | 50 |
| aftersale-flow-agent | 30 | 10 | 10 | 50 |
| 合计 | 60 | 20 | 20 | 100 |

每类任务 20 题，在两个项目合计后的拆分分布如下。每个类别由 5 个任务族构成；每个任务族有两个仓库版本和两种提问表述，共 4 题。

| 任务类别 | Train | Validation | Test | 总计 |
| --- | ---: | ---: | ---: | ---: |
| 单文件分析 | 12 | 4 | 4 | 20 |
| 跨模块调用链 | 12 | 4 | 4 | 20 |
| 架构分析 | 12 | 4 | 4 | 20 |
| 多步骤问题定位 | 12 | 4 | 4 | 20 |
| 长程任务恢复 | 12 | 4 | 4 | 20 |

标准事实共 222 条，源码证据标注共 286 条。总数由任务所需内容决定，没有为每题设定相同事实数或证据数。所有任务均包含任务目标、标准事实、验收要素和源码证据。

## 任务族与数据泄漏检查

同一 `taskFamilyId` 下的仓库对应题及提问变体始终放在同一拆分。25 个任务族均为 4 题，覆盖两个项目；没有发现任务族跨 Train、Validation、Test 的情况。分组依据是任务目标和证据范围，并人工检查了任务目标、提问表述和证据文件，避免相同任务或近似任务跨集合。

任务族分布：

| 类别 | Train | Validation | Test |
| --- | --- | --- | --- |
| 单文件分析 | `sf-create-endpoint`、`sf-redirect-routing`、`sf-checkpoint-version` | `sf-background-graph` | `sf-agent-operations` |
| 跨模块调用链 | `cc-create-publication`、`cc-agent-state-publication`、`cc-thread-identity` | `cc-redirect-policy` | `cc-risk-job-lifecycle` |
| 架构分析 | `ar-service-boundaries`、`ar-control-planes`、`ar-session-write-ownership` | `ar-agent-topology` | `ar-authoritative-state` |
| 多步骤问题定位 | `md-idempotency-replay`、`md-checkpoint-scope`、`md-command-replay-persisted` | `md-version-conflict` | `md-worker-retry` |
| 长程任务恢复 | `lh-persisted-checkpoint`、`lh-recovery-policy`、`lh-terminal-reconcile` | `lh-child-workflow-restore` | `lh-risk-job-resume` |

风险任务的调度执行链和 Worker 重试题均放在 Test；并发版本冲突题放在 Validation，避免把同一 Worker 的常规执行与失败重试拆到不同集合。Validator 能检查任务族是否跨拆分，但不执行文本相似度分析；未来新增任务时仍需人工审查任务目标和证据范围，并正确维护 `taskFamilyId`。

## 固定源码与证据验证

| 项目 | Git Commit | SHA-256 指纹 | Git 跟踪文件数 |
| --- | --- | --- | ---: |
| ShortLink | `201fd714a55f04617d5795695690bce906491b04` | `c6ead9c10ff8e2cb95747faea8d8df34201075745d3a5825874a7aba1ecc6bed` | 2,307 |
| AfterSaleFlow-Agent | `73840ea9258010f4c74b4bc049ac8eb755ceaa28` | `d0b75cb4e08a4b50f9d65a2a6166eec2f594884ec94a4885d27ed8c5607a089b` | 2,905 |

`benchmark:tasks:validate` 在两个干净的固定提交上通过。校验器确认了 100 道题的结构与数量、每项目拆分、25 个任务族的拆分一致性、Git 提交、跟踪文件指纹，以及全部 286 条证据的文件、行号和源码原文。没有使用模拟源码；两个业务仓库均未修改。

复现命令：

```powershell
npm run benchmark:tasks:validate --workspace=@pi/personal-agent -- `
  --suite benchmarks/agent-task-repository-suite.v1.json `
  --source "shortlink-main=C:\work\shortlink-main" `
  --source "aftersale-flow-agent=C:\work\AfterSaleFlow-Agent-main"
```

两个本地源码 checkout 存放在 `.artifacts/evaluations/source-checkouts/`，不会随本次提交进入仓库。其他环境需按 README 中的固定 commit 准备干净 checkout 后复现。

## 未完成项与适用范围

- 本阶段只验证数据集，不调用模型、不运行 Agent，也不报告任务成功率、答案质量、延迟或费用。
- 校验器验证证据锚点是否对应固定源码；它不判定标准事实的语义正确性。任务目标和事实与引文的对应关系已做人工抽样检查，仍未逐条完成第二位标注者的独立复核。
- 当前任务族防泄漏检查依赖人工归组和 `taskFamilyId`；校验器本身不计算跨任务文本相似度。
- 自动评分所用的 `acceptedPhrases` 尚未经过真实模型答案上的同义表述覆盖评估。后续进行回答质量评测前，应先审查各事实与验收要素的可接受表述，避免仅因措辞不同漏计。
