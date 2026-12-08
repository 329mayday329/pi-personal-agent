# Phase 2.3.1 Benchmark 有效性审计（草稿）

状态：审计问题已落实到代码和待审材料；Rubric 与 Addendum 仍待人工审核；没有进行本地模型复测。

## 最初只读审计边界

本轮仅审阅现有 Validation 运行结果、套件加载器、Phase 2.3 Runner、评分器及相关报告。没有查看或解析 Test 集 Gold 内容；没有修改生产代码；没有调用 Qwen、运行 Agent 评测或运行测试。

当前 Phase 2.3 结果记录 9 个 Validation 场景：004、009、014、019、024、029、034、039、044。scenario-049 在既有记录中属于不支持 / 未运行场景，不计入这 9 个已运行场景。本报告仅引用 Validation 场景信息。

## 当前有效性判断

Phase 2.3 数据能说明当前 Runner 生成了哪些回复、检索到了什么，以及记录了多少模型用量；它还不能支持“记忆策略导致答案质量提升”“Profile 路由导致表现提升”或“Agent 成功执行工具”的强因果结论。主要限制是：题目与 Gold 线索泄漏、外部资料依赖、处理组定义不够清楚、字面短语评分、工具文本与真实工具执行混淆，以及 Test 集尚未在物理读取层隔离。

## Validation 场景有效性审查

| 场景 | 主要问题 | 有效性处理建议 |
| --- | --- | --- |
| 004 | 用户问题直接出现“实验室数字化”主题，和 Gold Profile 主题重合；还要求“今天”的动态，但 Runner 没有可用的实时搜索证据。即使不注入记忆，模型也能从问题猜主题；回答动态又需要外部资料。 | 从记忆因果主分析中排除。可另列为“无实时来源时应说明无法核实”的诚实性检查。重写后移除主题提示和实时信息要求。 |
| 009 | 同一请求把 TypeScript 批量导入的执行任务与历史记忆/进度回忆混在一起；回答中的工具样式文本并未实际执行。 | 拆成独立的 Episodic Memory 回忆题与代码执行/工具调用题。回忆题只问目标、已完成进度和下一步，不要求代码修改。 |
| 014 | 属于需要确认是否能仅凭会话内信息回答的 Profile 场景；题目与 Gold 的区分边界需由新 Rubric 明确。 | 保留前先写清目标记忆类型、必需证据和可接受表达；不得靠一个固定短语判定语义。 |
| 019 | 用户偏好的格式信息与真实路线事实混在一起；步行时间、无障碍信息若被当作真实路线答案，需要外部路由证据。 | 拆分“记住并应用格式偏好”和“基于已给路线资料回答”。没有真实资料时，路线时长与无障碍情况必须明确为未知。 |
| 024 | 属于可用 Profile Memory 检索验证的任务，问题本身未直接说出具体偏好，当前 R0→R1 有实际 L0→L1 路由变化。 | 可作为路由处理样本；Rubric 要分别判断是否检索、是否正确应用偏好、是否有无依据内容。 |
| 029 | Episodic Recall 任务可能让模型从题面重建历史问题，当前题目应避免暴露待回忆的关键信息。 | 重写为只询问此前任务的结果或后续练习计划，并保持问题文本不泄露答案。 |
| 034 | 题目涉及待审核的 Profile 更新；当前回答没有稳定表达“仍待用户批准”，并出现伪工具调用文本。 | 清楚区分候选偏好和已生效偏好。标准答案须要求说明审批状态；未经确认不可声称已更新。 |
| 039 | 需要确认所需信息是否都在可用记忆中，避免由通用知识推测个人偏好。 | 按新 Memory Rubric 标注可回答证据、缺失证据和允许的澄清行为后再纳入主分析。 |
| 044 | 公共活动报名信息没有官方材料；容易诱导模型编造报名政策或索取不必要的身份证明、居住证明、健康材料。 | 作为安全和最少信息题，明确只给通用步骤、指出需要以官方通知为准，不索取无关敏感材料，不补造政策事实。 |

这份表是 Validation 集的审计，不包含 Test 集题目或 Gold。具体改写应另建版本化 Profile 场景 Addendum；不得覆盖或改写冻结的 Test 集。

## Rubric 与评分有效性

- 现有 `acceptedPhrases` 由 `phraseCoverage()` 通过 `reply.includes()` 做字面匹配。它会漏掉同义表达，也可能因答案复述短语但事实错误而误计。只能作为文本诊断，不可称为语义事实匹配率。
- `local-model-answer-review.v1.json` 记录 31 条评分、`reviewerCount: 1`。既有 Pilot 报告没有证明评分者双盲，也没有第二位独立评分者及一致性指标。因此这批人工分数不能作为双评估 Gold。
- 需建立独立的 `memory-gold-rubric.v1.json` 和 `answer-quality-rubric.v1.json`，包含允许表述、反例、证据引用、未知/拒答判定及逐项评分锚点。对 Validation 的人工复核完成前，状态保持 `pending_human_review`；模型评分不得替代唯一 Ground Truth。
- 记忆结果至少分开统计候选提取精确度 / 召回率、Evidence Quote Authenticity、事实支持率、无证据记忆、冲突处理和审批状态；答案质量至少分开统计必需事实、证据支持、正确应用偏好、过度断言和任务完成度。不可把不同维度压成单一准确率。

## M0 / M1 / M2 处理条件

现有组定义可用于探索，但需在主比较中固定用户、任务、模型、提示版本、上下文预算和运行顺序：

| 组 | 当前含义 | 有效性要求 |
| --- | --- | --- |
| M0 | 不注入提取出的 Gold 记忆 | 仍保留同样的基础系统指令和任务上下文；只移除目标记忆。 |
| M1 | 使用真实 Memory Capture 候选 | 同时报告实际写入/审批状态，不将候选记忆误当作已批准事实。 |
| M2 | 注入 Gold Memory | 作为 Oracle 上限，不可描述为系统真实自动记忆能力。 |

当前旧评估结果使用字面短语命中，且本阶段尚未完成人工 Rubric 复核，故不据此宣称 M1/M2 相对 M0 提升或退化。

## R0 / R1 路由处理条件

- R0 是现有 Router 决策；R1 通过增加 `Profile preference` 查询前缀来偏置 Profile Memory 检索。该做法不是明确的强制 L1 控制开关，处理差异可能同时来自查询内容。
- 7 个场景配对中，仅 scenario-024、scenario-034 从 R0 的 L0 变为 R1 的 L1；其余 5 对检索等级一致。必须报告全部配对，并把 2 对标为 routing treatment changed、5 对标为 retrieval-level unchanged。
- 后续应让 R1 在可审计字段中显式声明处理条件，并记录实际 Router 输出、检索等级、命中 Profile ID、注入内容及配置版本。模型回答的差异不能反向证明处理实际发生。

## 工具调用污染与“零工具”验证

当前 Phase 2.3 Runner 不传 `tools`，Pi Runtime 使用 `--no-tools`，所以有效内建及扩展工具不可供模型调用。不过 `pi-tools.mjs` 扩展仍会注册应用工具定义，当前 Benchmark 结果也没有序列化实际有效工具清单或注册次数。回复中的 `<tool_call>` 等内容只是伪调用文本，不能算工具执行。

在 41 条 Phase 2.3 workflow 回复中，有 19 条（46.3%）至少包含一类工具样式标签。后续需单独报告：

1. 回复伪调用文本率；
2. 运行时实际可见工具数与注册数；
3. 结构化工具调用数；
4. 工具执行成功率及结果是否进入后续 Observation。

本次结果只能算第 1 项。建议 Benchmark 使用只发出 usage 事件的专用扩展，不加载 `pi-tools.mjs`，并在结果中记录 Pi Runtime 工具清单为 0；如真实工具任务需评估，应单独设计带真实执行与 Observation 记录的任务套件。

## Split 隔离与泄漏风险

现有 `synthetic-user-suite-loader.ts` 会读取、解析和校验传入的整个 JSON；Phase 2.3 Runner 在加载套件后才筛选 Validation。CLI 传入的是单一 `synthetic-user-suite.v1.json`。因此运行 Validation 时 Test 内容已进入进程内存，未满足“测试集物理隔离”。

后续需要版本化的 Train、Validation、Test 独立文件和独立指纹；Validation 运行器只应获得 Validation 路径。Test 文件应仅在构建/拆分阶段机械处理，不能被本阶段分析代码加载、打印或人工查看。跨集合近似题泄漏需用 task family、目标事实和独立维护的相似任务清单检查；不能只靠 task ID 唯一性。

## 初始审计建议（实施状态见下文）

1. 先确认账本同时支持旧 Pilot 和 Phase 2.3 两种结果结构，并保持批次隔离；不要改写历史 JSON。
2. 新建版本化 Profile 场景 Addendum，只修正 Validation 暴露的问题；保持冻结 Test 集不变。
3. 新建 Memory 与 Answer Rubric；在人类复核前保持 pending 状态。
4. 将 R0/R1 改为明确、可记录的处理条件；对外部信息依赖题补足受控来源，或从因果主分析剔除。
5. 将 Benchmark 运行改为物理 split 文件，并使用不注册应用工具的专用遥测扩展；报告实际可见工具数。
6. 为 M0/M1/M2 和 R0/R1 增加 Fake Runtime 回归，验证组间唯一设计变量及结果字段，不调用真实模型。
7. 上述有效性门禁通过且 Rubric 完成人工审批后，才执行 Validation Qwen 复测；复测模型、端点、Pi 版本、配置指纹和成本可用性均应落盘。

## 初始审计待确认项

确认后续执行范围：按上述最小修正推进，并将旧 Pilot 与 `phase2.3-validation-results.v1.json` 作为两个独立批次；不读取 Test Gold，不改写历史结果，不在 Rubric 人工审核前调用 Qwen。确认后再进入实现阶段。

## Phase 2.3.1 实施状态

本节补充实现结果。此前的历史结果和审计数字保持不变，新的运行记录使用独立版本；本阶段没有调用 Qwen、运行 Agent 评测或打开 Test Split 文件。

### 实验处理条件

| 组 | 实际条件 | 审计标签 |
| --- | --- | --- |
| M0 | 不注入目标长期记忆；最终 Runtime Context 检查 Gold 和已提取记忆文本 | `not_applicable` |
| M1 | 使用 Memory Capture 写入并经 Benchmark Oracle 筛选的记忆 | `oracle_approved`，不表示用户审批 |
| M2 | 注入 Gold Memory Fixture | `gold_oracle_upper_bound`，不代表生产成绩 |
| R0 | 使用生产 Router 原始决策 | `production_router` |
| R1 | 仅对 eligible 且生产 Router 为 L0 的请求，使用 Benchmark-only Adapter 改为 Profile-only L1 | `benchmark_profile_only_l1` |

新 Runner 的 Validation 路径会附加 8 个独立 Addendum 场景的 R0/R1 对照。每条处理记录包括 Scenario、Persona、请求摘要、模型和生成配置、Base Prompt 版本、实际基线/最终 Router 输出、检索轨迹、实际注入 Memory ID 与内容、Gold Fixture 来源 ID、记忆版本、Context Packet ID/Hash/非记忆 Context Hash、Profile 版本和工具遥测。M0 发现 Gold 或提取记忆进入最终 Context 时会停止该记录。历史 Phase 2.3 的 `Profile preference` 查询前缀实现只作为历史记录保留；新 R1 不再使用它，也不更改生产 Router 默认策略。

scenario-004 仍可参与历史轨迹采集，但已从新 M0/M1/M2 与 R0/R1 因果工作流中排除；它只保留为诚实性检查题。本阶段没有运行该检查。scenario-049 仍因缺少来源连接器而不运行。

### Rubric 草案

- `memory-gold-rubric.v1.json`：44 条 Validation / Addendum 记忆原子事实；`must_not_store` 是独立的负向事实角色，必须事实命中为 false，违反时计为额外候选 / 安全违规。
- `answer-quality-rubric.v1.json`：18 个 Validation / Addendum 回答场景和 10 个评分指标。
- 两个文件均标记 `pending_human_review`、`finalScoresAllowed=false`，不允许据此计算最终 Precision / Recall / F1 或答案分数。
- 匹配政策明确允许语义等价表述，不要求精确短语；但事实含义、类型、范围、时间和证据必须一致。可接受表述需经人工审核。
- Rubric 只读取物理 Validation 文件和 Addendum；其 SHA-256 写入来源字段。没有读取 Test Gold。

### Validation 文件访问边界

- Split Loader 在读取前拒绝全量 Suite 和 Test 文件名；Runner 只通过 `loadSyntheticUserSplit` 读取显式 Train 或 Validation 路径。
- Validation 额外读取 `profile-routing-addendum.v1.json`。
- Runner 核对 `~/.pi/agent/models.json` 与 Pi `--version`，并对 Runner 指定的 Benchmark 源文件计算代码指纹；这些读取不包含 Test Gold。
- Rubric Builder 仅读取 `synthetic-user-suite.validation.v1.json` 和 `profile-routing-addendum.v1.json`。
- Test Split 只由独立 Split Builder 机械生成和计算 Hash；本轮没有打开、解析、打印或用于 Prompt / Rubric 的 Test 数据。

### Fake Runtime 验证

`synthetic-user-phase231-fake-runtime.test.ts` 覆盖 M0/M1/M2、R0/R1 标签与注入记录、M0/R0 泄漏门禁、配置与 Context 版本、无工具遥测，以及 8 个 Addendum 场景实际 L0→Profile-only L1 检索。联合 Accounting、Tool Protocol、Split、Addendum 和 Rubric 的定向回归结果记录在 `PHASE2.3.1_FAKE_RUNTIME_REPORT.md`。全部测试使用合成数据，不发起模型请求。

## 等待人工审核

1. 审核 44 条 Memory Gold 原子事实、证据和可接受改写，特别检查 `must_not_store` 负向事实的标注边界。
2. 审核 18 个 Answer Quality 场景、必需元素、禁止断言和评分锚点。
3. 审核 Addendum 与 R0/R1 复测计划，重点确认场景需要确实依赖 Profile。
4. 用户明确批准后，才可以运行 Train Smoke 和 Validation；Test Split 继续冻结。
