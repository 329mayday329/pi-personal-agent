# Agent Task Repository Suite v1 质量报告

日期：2026-12-07
数据集：`agent-task-repository-suite`，版本 `1.0.0`

## 数据规模与拆分

| 项目 | Train | Validation | Test | 总计 |
| --- | ---: | ---: | ---: | ---: |
| shortlink-main | 30 | 10 | 10 | 50 |
| aftersale-flow-agent | 30 | 10 | 10 | 50 |
| 合计 | 60 | 20 | 20 | 100 |

| 任务类别 | Train 任务族 | Validation 任务族 | Test 任务族 | 任务族总数 |
| --- | ---: | ---: | ---: | ---: |
| 单文件分析 | 3 | 1 | 1 | 5 |
| 跨模块调用链 | 3 | 1 | 1 | 5 |
| 架构分析 | 3 | 1 | 1 | 5 |
| 多步骤问题定位 | 3 | 1 | 1 | 5 |
| 长程任务恢复 | 3 | 1 | 1 | 5 |
| 合计 | 15 | 5 | 5 | 25 |

每个任务族覆盖两个仓库、每个仓库有两种提问表述。因此 100 道提示对应 50 组唯一评分规则和 25 个任务族，不等于 100 个独立任务。Test 只有 5 个独立任务族；其 20 道提示包含仓库对应题和措辞变体，统计结论应按 5 个任务族理解。

数据含 246 条事实标注，合并同一项目、任务族和事实 ID 后为 123 条事实定义；398 条证据标注合并为 199 个唯一 Fact/Evidence 锚点。每题有两个验收要素，共 200 条任务实例；其中 8/123 个唯一事实短语列表、8/100 个唯一验收要素短语列表提供了额外可接受表述。所有任务阈值为 75。事实和证据数量依任务而定，Validator 不要求固定数量。

## 数据集修正

完成了对 100 个提示、标准事实、验收要素和证据范围的复核，并修正以下问题：

- AfterSale `lh-risk-job-resume`：纠正条件方向。`REGISTERED` 且没有 `latest_attempt`、并允许重试时才可恢复；执行态缺少 attempt 会抛出 `GRAPH_EXECUTING_COMMAND_ATTEMPT_MISSING`。
- ShortLink `sf-agent-operations`：把目标限定为 `POST /recover-existing` 的授权检查与委派，不再要求源码未覆盖的全部 Controller 操作。
- AfterSale `sf-agent-operations`：补全 Hearing intake 的入口、条件路由和 operation/proposal/END 关系，并引用图定义及操作契约。
- ShortLink `md-worker-retry`：补全 claim 条件、最大尝试数、退避与上限、预算耗尽和 `RETRY_WAIT` 状态。
- ShortLink `lh-risk-job-resume`：把题目收窄为幂等任务身份和创建，不再要求该服务承担源码没有实现的恢复查询行为。
- ShortLink `ar-authoritative-state`：把 README 证据限定为文档说明，不据此断言 Redis 或运行时权威状态。
- AfterSale `cc-risk-job-lifecycle`：明确 README 只作为架构交互说明；实现行为由代码证据支持的事实单独表达。
- AfterSale `lh-recovery-policy` / `lh-terminal-reconcile`：把 `RESULT_CHECKPOINTED` 的 `invoke_model=False` 证据从 `TECHNICAL_COMPLETED` 分支的第 86 行更正为该分支自身的第 93 行。新增回归测试防止误用相邻分支的行号。

另外收窄了若干调用链、架构边界、checkpoint 和恢复题的结论范围；补充了可接受短语。每题验收要素现对应可观察的答案要点，但与首尾标准事实有重叠，不能视为独立于事实命中率的完整质量维度，详见“限制”。

## 证据核验

证据复核清单：[`agent-task-repository-suite.v1-evidence-review.json`](agent-task-repository-suite.v1-evidence-review.json)。每条记录包含项目、任务族、事实 ID、事实表述、证据 ID、文件、行号、原文、证据类型、复核状态和复用该锚点的题目 ID。按唯一 Fact/Evidence 锚点复核，而不是把两种提问表述重复计算成两次独立复核。

| 证据类型 | 唯一锚点 | 已核验 | 待核验/拒绝 |
| --- | ---: | ---: | ---: |
| 实现代码 | 176 | 176 | 0 |
| 文档（README、注释或 Javadoc） | 23 | 23 | 0 |
| 测试代码 | 0 | 0 | 0 |
| 合计 | 199 | 199 | 0 |

Test 拆分的 58 个唯一锚点全部核验，状态为 `frozen`。复核由单人完成，没有第二位标注者独立复核。文档证据只用于支持文档中明确写出的架构或职责，不作为运行时实现证据。证据类型按文件与原文分类；文档注释仍不能替代可执行代码证明。

固定快照如下：

| 项目 | Git Commit | SHA-256 指纹 | Git 跟踪文件数 |
| --- | --- | --- | ---: |
| ShortLink | `201fd714a55f04617d5795695690bce906491b04` | `c6ead9c10ff8e2cb95747faea8d8df34201075745d3a5825874a7aba1ecc6bed` | 2,307 |
| AfterSaleFlow-Agent | `73840ea9258010f4c74b4bc049ac8eb755ceaa28` | `d0b75cb4e08a4b50f9d65a2a6166eec2f594884ec94a4885d27ed8c5607a089b` | 2,905 |

现有 `benchmark:tasks:validate` 检查两个固定提交的干净工作区、跟踪文件指纹、全部证据路径/行号/原文及任务计数。它不能判断某行是否在语义上支持事实；本次额外的人工证据清单和错误分支回归测试补上了这一缺口。业务仓库没有被修改，也没有使用模拟源码。

## 任务族与近似题泄漏

相似度报告：[`agent-task-repository-suite.v1-similarity.json`](agent-task-repository-suite.v1-similarity.json)。检查包括规范化后的完全重复提示、提示核心三字符 n-gram Jaccard（近似阈值 0.30）、标准事实短语交集、证据路径/行号交集，以及任务族跨拆分检查。

| 检查 | 结果 | 处理 |
| --- | ---: | --- |
| 完全重复提示对 | 0 | 硬失败条件，未触发 |
| 近似提示对 | 5 | 全部位于同一拆分，供人工确认 |
| 跨拆分相似度告警 | 0 | 未发现跨拆分近似题 |
| 跨拆分任务族 | 0 | 硬失败条件，未触发 |
| 同项目任务族的提示变体组 | 50 | 每组两种表述，共 50 对；评分规则完全一致 |
| 跨项目对应任务族 | 25 | 对应题有意保持同拆分，不视为独立样本 |

5 个近似提示对中，2 对是同一任务族在两个仓库中的对应问题；另外 3 对分别涉及同一 Train 拆分内的 AfterSale 命令重放、恢复策略，以及 ShortLink checkpoint 版本。它们共享部分提示或证据，但没有跨拆分，因此当前未构成集合泄漏。近似度是字符级启发式，不替代人工判断。

## 可接受表述与评分边界

8 个事实和 8 个验收要素的短语列表增加了经核对的同义/等价写法。其余列表保留单一表述，因为它们对应较具体的标识符、状态、条件、数值或源码调用。

当前 evaluator 仍采用字面短语匹配，证据也要求事实和引用出现在同一答案行。因此：

- 未录入的同义表达仍可能漏计；此次改动降低了已知短语差异造成的漏计，但没有实现语义判分。
- 单人复核的“支持”状态不代表真实模型回答已通过覆盖率校准。
- 每题的两个验收要素部分复用事实短语，`taskCoverage` 与 `factAccuracy` 存在重复计分风险。
- 所有阈值仍为 75；本阶段没有调用模型、运行 Agent 或进行阈值校准。

## 验证与未完成项

- `benchmark:tasks:validate`：通过，100 题、两个源码快照、398 条证据注释均有效。
- `benchmark:tasks:quality`：通过，199 个唯一锚点全部核验，Test 拆分冻结；0 个重复提示、0 个跨拆分告警、0 个硬失败。
- 质量审计测试：覆盖证据冻结门槛、拒绝矛盾证据、文档证据分类、任务族分组、重复提示和近似提示、变量事实/证据数量，以及 `RESULT_CHECKPOINTED` 行号回归。
- 未完成：第二位标注者独立复核；扩充 Test 的独立任务族；在模型回答样本上校准可接受表述、验收要素和 75 分阈值。
- 未运行 Agent 或真实模型评测；不提供任务成功率、答案质量、延迟或费用结论。

复现命令（在两个固定源码 checkout 已准备好后运行）：

```powershell
npm run benchmark:tasks:validate --workspace=@pi/personal-agent -- `
  --suite benchmarks/agent-task-repository-suite.v1.json `
  --source "shortlink-main=C:\work\shortlink-main" `
  --source "aftersale-flow-agent=C:\work\AfterSaleFlow-Agent-main"
npm run benchmark:tasks:quality --workspace=@pi/personal-agent
```

质量报告只描述当前固定版本的数据集和标注，不代表两个业务仓库的当前分支状态。源码 checkout 存放在 `.artifacts/evaluations/source-checkouts/`，不会随数据集提交。
