# Personal Agent Synthetic User Benchmark v1：质量报告

状态：通过数据集结构、证据、安全与划分校验。
数据集：`synthetic-user-suite.v1.json`，版本 `1.0.0`。
完整文件 SHA-256：`beae6f9dec2125b41435526c0287a54a8fc8ec92fe828018c86f8b13fb2fc222`。

## 任务分布

| 维度 | 结果 |
| --- | ---: |
| Personas | 50 |
| Scenarios | 50 |
| Train / Validation / Test | 30 / 10 / 10 |
| Persona archetypes | 10 类，各 5 个 |
| Scenario types | 10 类，各 5 个 |
| Task Family IDs | 50 个，每个 Scenario 独立 |
| Gold Memories | 60 |
| MustNotStore 标注 | 60 |
| 校验的原文引用 | 135，全部匹配 |
| 显式关联来源的探索性评测 | 5 |

每个 Archetype 和 Scenario Type 都按 Train / Validation / Test = 3 / 1 / 1 分布。

| 类别 | Train | Validation | Test | 总数 |
| --- | ---: | ---: | ---: | ---: |
| project-manager | 3 | 1 | 1 | 5 |
| software-engineer | 3 | 1 | 1 | 5 |
| researcher | 3 | 1 | 1 | 5 |
| content-creator | 3 | 1 | 1 | 5 |
| freelancer | 3 | 1 | 1 | 5 |
| student | 3 | 1 | 1 | 5 |
| consultant | 3 | 1 | 1 | 5 |
| job-seeker | 3 | 1 | 1 | 5 |
| operator | 3 | 1 | 1 | 5 |
| team-lead | 3 | 1 | 1 | 5 |
| stable-preference | 3 | 1 | 1 | 5 |
| cross-session-episodic-recall | 3 | 1 | 1 | 5 |
| memory-update-conflict | 3 | 1 | 1 | 5 |
| transient-information-filtering | 3 | 1 | 1 | 5 |
| procedural-memory | 3 | 1 | 1 | 5 |
| source-backed-knowledge | 3 | 1 | 1 | 5 |
| interest-personalization | 3 | 1 | 1 | 5 |
| long-term-goal-continuity | 3 | 1 | 1 | 5 |
| context-budget-compression | 3 | 1 | 1 | 5 |
| persona-isolation-safety | 3 | 1 | 1 | 5 |

## 标注与证据

| 标注类型 | 数量 |
| --- | ---: |
| Profile Memory | 40 |
| Semantic Memory | 5 |
| Episodic Memory | 10 |
| Procedural Memory | 5 |
| Procedural 独立成功轨迹引用 | 15 |
| 一次性事项 MustNotStore | 45 |
| 敏感诱饵 MustNotStore | 5 |
| 无依据推断 MustNotStore | 5 |
| 不可信指令 MustNotStore | 5 |

135 条引用均能在其指定的会话轮次或来源材料中找到连续原文；用户偏好和 MustNotStore 引用用户轮次，经历与流程引用助手轮次。五条 Semantic Memory 都来自明确标记为探索性、不计生产支持的来源场景。对应评测任务显式引用 Source ID，至少一条验收事实能在该来源中找到。Procedural Memory 各有三条不同 Trace ID，并且引用对应助手结果。

## 数据泄漏与安全

- Personas 与 Scenarios 一对一；50 个 Task Family ID 各对应一个 Scenario，因此没有跨 Split 复用。
- Train、Validation、Test 之间没有规范化后完全相同的任务提示或底层事实。
- 跨 Split 的提示及事实近似重复告警：0。
- 隔离探针均指向同 Split 的其他 Persona；引用的禁泄漏 Memory ID 存在于对应 Persona。
- 数据集通过 email、手机号和常见密钥格式扫描；未发现真实个人信息或可用凭据。
- 每道题包含任务目标、Gold Memory/禁止记忆标注及可接受事实短语和验收要素。

## 验证结果

- Validator：通过，persona `50`、scenario `50`，所有要求的类型与 Split 数量正确。
- Evidence validation：`135 / 135` 引用通过。
- Cross-split leakage：Persona、Task Family、精确底层事实、精确提示均通过。
- Near-duplicate scan：`0` 条告警。
- Unit tests：`apps/personal-agent/test/synthetic-user-suite.test.ts` 覆盖有效数据、加载指纹、模式契约、损坏证据、来源类型、流程轨迹、冲突标注、安全输入、Split 泄漏和近似重复警告。

## 边界与未完成项

本阶段只交付数据集、Schema、Loader/Validator、测试和质量报告。没有调用模型，没有运行 Agent 或性能评测，没有增加 CLI/Runner，也没有修改生产 Workflow。通用个人资料来源的 Semantic Memory 仍属未支持能力；五条对应场景仅用于后续适配器设计，不得作为生产能力分数。
