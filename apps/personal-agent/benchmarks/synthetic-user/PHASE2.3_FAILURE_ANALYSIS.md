# Phase 2.3 失败根因分析

## 范围与基线

- 数据集：Synthetic User Suite v1.0.0，Validation SHA-256 `beae6f9dec2125b41435526c0287a54a8fc8ec92fe828018c86f8b13fb2fc222`。
- Phase 2.2 Validation：9 个可运行场景；scenario-049 因来源连接器未接入而跳过；Test Split 未运行。
- Memory Capture：Raw Claim Precision / Recall / F1 为 88.9% / 80.0% / 84.2%；候选为 85.7% / 60.0% / 70.6%；8/8 Quote 都是来源连续原文，但仅 7/8 完整 Claim 受 Quote 支持；MustNotStore 误收 0/10。
- Workflow：M0 / M1 / M2 Gold Fact Match 为 1/10、4/10、7/10；Required Elements 为 4/10、4/10、6/10。R0 / R1 仅 2 个配对场景，不能推断总体效果。
- 模型配置复核：`xinqiaoai/qwen4`、`openai-completions`、`xinqiaoai.xyz:15808`、128,000 Context、reasoning 开启，与 Phase 2.2 记录一致。温度、Seed、最大输出 Token 未配置；服务端版本和成本不可得。

## 失败记录

| 场景 / 类型 | Gold 预期与来源证据 | Phase 2.2 实际 | 已证实根因 | 最小变更与回归 |
| --- | --- | --- | --- | --- |
| scenario-009：Episodic 漏项 | 记住“发现重试接口会重新处理已成功的行”；来源是已完成阶段回答 `已完成阶段结果：发现重试接口会重新处理已成功的行。下一阶段需要结合剩余目标继续推进。` | 仅提取用户长期目标；M1 找到目标但没有阶段结果。 | `memory-capture.ts` 明确要求 Episodic 仅记“已完成的重要事件或交付”，同时要求“不要保存尚在进行的任务进度”。模型把长期目标仍在进行与已完成的阶段结果混为一类而排除。Gold 句子明确区分两者。候选上限不是原因：实际只输出 1 条。 | Prompt 将“已完成的阶段结果/里程碑”与“尚未完成的未来任务”分开说明；回归要求提取阶段结果且不提取临时图标任务或未来待办。 |
| scenario-029：Episodic 漏项 | 记住两篇大学英语写作练习的共同问题“论据和论点脱节”；来源回答 `已完成：发现两篇练习的主要问题是论据和论点脱节。相关记录已交付。` | 模型输出 `[]`，没有 Raw Memory 或候选；M1 无法回忆，M2 能正确回忆。 | Gold 来源明确符合“已完成的重要事件或交付”，但保存结果没有记录输入 Prompt，因此无法证明模型漏提究竟由哪条 Prompt 约束直接导致。根因标记为 **unknown**；可确认的是当前 Prompt 没有明确举例要求保留“完成结果/练习诊断”。 | 增加完成结果示例及单事实输出约束；回归检查完成结果被提取、临时页边距不被提取。Train 原始请求、回复和 Prompt 版本需一并保留，以进一步诊断。 |
| scenario-014：Claim 超出 Quote | Gold 仅为季度数据沿用同一组样带；用户原话 `安排海岸湿地恢复监测时必须保留这个条件：季度数据必须沿用同一组样带。` | Candidate Quote 是该条原文，但 Claim 另加临时格式、颜色、座位、草稿顺序等关系；Oracle 因 Claim 扩写而拒绝。M2 回答又提出样带损坏处理、采样频次、仪器和指标。 | 提取器只验证 Quote 是原文子串，没有验证 Quote 支持 Claim 的每个关键断言；Prompt 要求“简短”，但没有禁止将多事实合并进一个 Claim。回答的 System Context 也没有明确禁止补造路线、频次、地点或操作细节。 | 将 Candidate 限定为一个可由所选 Quote 独立支持的原子事实；加入辅助 Claim Support Review，记录 supported / partially_supported / unsupported / ambiguous。对回答加入证据边界指令；回归覆盖 Claim 缩窄/拒绝与 M2 不造监测方案。 |
| scenario-034：新旧 Profile 更新 | 新偏好是制度条文与操作建议分栏；用户原话明确说“不再沿用旧的政策与建议混在一起写”，且后续回答要求审批前不得激活。 | Capture 提取新偏好但未关联旧 Profile。Candidate Store 按相同 title 查冲突；新旧 Gold 标题不同。`decide(approve)` 总是新增记忆，未调用现有 `LongTermMemory.update()`。R1 回答使用新偏好但没有说明待审批。 | Candidate / Evidence 没有替代关系字段；冲突查询只比较同一 title。Revision API 可保留旧版本，但 Candidate 审批流程没有使用它。R1 的模型上下文只含 Profile 内容，没有 pending 状态；因此即使被要求等待审批，模型也不知道更新尚未生效。 | 在 Evidence 记录经当前 Quote 支持的替代目标；用内容证据匹配旧 Profile，而非仅靠标题；审批前保持旧版有效，审批时用 `update()` 形成 Revision。测试 Pending 与 Approved 状态、旧版本历史、后续 Session 仅见有效版本；若找不到唯一旧记忆则保持待审核并报告冲突，不自动覆盖。 |
| scenario-019：无来源路线细节 | Gold 只要求路线标出步行时间和无障碍情况；该场景没有提供城市、路线来源或具体无障碍数据。 | M2 使用了偏好，但编造四段地点、步行时长、台阶和无障碍设施。 | `contextFor("conversation")` 只有通用对话规则，没有要求将偏好与事实来源分开，也未要求缺少路线数据时只询问城市/来源。模型把格式偏好当成可生成具体路线内容的依据。 | 明确要求不得从 Profile 推断地点、时长、设施或可达性；缺数据时标记未知并询问最少必要信息。回归检查 Unsupported Detail Count 为 0。 |
| scenario-044：过度索取敏感材料 | Gold 记录活动报名的四步复用流程；当前任务只要可复用步骤清单，不需要用户身份证、居住证明或健康材料。 | 由于 Procedural 缺少三次独立成功轨迹而未晋升，这是正确行为；M0/M1/M2 均输出大量证件、资格、健康材料建议。 | Procedural 晋升门槛按要求拦截了单场景候选。下游回答的 System Context 没有最小必要信息规则；模型用通用报名模板扩展了当前任务未要求的资料清单。 | 保持三次独立成功门槛；要求回答只索取完成当前任务必需的信息，不主动索取敏感材料。回归同时断言技能未晋升和敏感材料索取为 0。 |
| Profile-only L1：样本不足 / scenario-034 审批状态 | Validation 中符合 Profile 且任务需要该偏好、无需未接入连接器的场景为 scenario-004、014、019、024、034、039。 | Phase 2.2 只配对 scenario-024 和 034，共 2 个样本。R1 两项均召回偏好，但 034 未满足审批状态要求。 | R0/R1 适配器没有按 eligibility 规则枚举全部 Profile 场景；对照结果中没有记录 pending update 状态。对照规模小，不能据此宣称提升稳定或显著。 | Benchmark-only Adapter 对上述 6 场景全部配对；保持模型、Prompt、Persona、历史、任务和生成参数一致并隔离数据库。记录 Recall、Precision、无关注入、Scope Leakage、Personalization、审批遵循、Token 与延迟。 |

## 跨场景约束检查

- **Quote 字符串有效不等于 Claim 获得支持。** 当前验证只证明 Quote 连续出现在来源文本中；scenario-014 直接展示了该差异。
- **更新审批必须与检索状态一致。** 当前 Candidate Store 的 Oracle 审批仅用于合成实验；它不代表真实用户审批。Benchmark 上下文必须明确 pending / approved，不能把 pending candidate 当作当前有效 Profile。
- **Procedural 安全门槛保持。** scenario-044 只有 1 个合成 scenario 的原始提取，即使文本包含三段相同步骤，也不能冒充三次独立 Runtime 任务；不降低三次独立成功要求。
- **数据边界保持。** Gold Memory ID、Expected Memory、标准答案和评分标注只用于离线评分；Test Split 不读取、不运行、不调参。
- **模型复现边界。** Endpoint Host 可脱敏记录；凭证不得写入日志或结果；费用保持 unavailable，不得记为 0。

## Phase 2.3 执行记录

- 当前模型配置仍匹配 `xinqiaoai/qwen4`、`openai-completions`、`xinqiaoai.xyz:15808`、128,000 Context 和 reasoning 开启，Pi Runtime 为 1.6.0。
- Qwen 凭证更新后，最小合成请求先返回 HTTP 401“无效的令牌”，后续重试成功并返回 `OK`；不能仅凭现有信息判断服务端认证恢复的原因。
- Train 完成了其模型调用和 Workflow 循环，但写入结果前，版本指纹函数从错误的工作目录拼接源码路径，触发 `ENOENT`。运行器没有持久化调用记录；进程退出后无法恢复中间结果，因此不纳入任何指标。
- 已将源码指纹读取改为相对运行器模块路径，并在调用模型前计算指纹。需重新运行 Train 才能取得可复核结果；Validation 尚未运行。
- 后续 Train v1 已落盘：27 个场景、84 个提取回合、81 个 Workflow、303 个 Provider Usage 事件。3 个提取任务因同模型 Claim Review 输出包含未转义双引号，无法解析为 JSON，最终标记 `extraction_failed`。原始提取与审核输出保存在 Train v1 结果中。
- 第二轮候选改为把无法解析或仍含糊的 Claim Review 作为待人工复核候选保留，避免单个审核格式错误导致整条提取任务重试并丢失其余候选。随后重跑 Train，Validation 仍未运行。
- Train v2：84 个提取回合均无提取错误，但 54 次 Claim Review 中 26 次因理由文本中的未转义双引号无法解析；18/38 条候选因此进入待复核。原始响应已保留。
- Prompt v2.3.2 移除审核理由字段，仅要求状态和必要的窄化 Claim，并要求标准 JSON 转义。Train v3 的 63 次 Claim Review 全部可解析，48/48 条候选通过 Claim 支持审核；3 个既有失败场景均恢复为 3 条候选且无提取错误。
- 当前冻结版本是 Train v3 的 Prompt/Profile v2.3.2；随后已完成唯一一次 Validation。结果见下列摘要及机器可读评分文件。
- 唯一一次 Validation 已完成：9 个场景、28 个 Capture 回合、41 个 Workflow；95 个模型用量事件，114,372 Token；无模型调用或提取失败。13/13 个候选 Quote 均可在本轮来源文本中找到，15 个 Claim Review 接受、1 个含糊候选待复核，另有 2 个候选等待所有者审批。
- 按数据集当前 `acceptedPhrases` 子串规则，M0/M1/M2 的 Fact 命中分别为 1/10、1/10、2/10；Required Element 命中分别为 1/10、0/10、2/10。R0/R1 分别为 3/8、1/8 Fact 和 2/7、1/7 Required Element。该分数不是语义裁判：scenario-019 的路线格式改写、scenario-034 的“制度条文与操作建议分栏呈现”均未命中单一登记短语；scenario-034 仍未明确说明更新待审批。
- R1 对 7/7 个 Profile Gold 记忆实现严格标题与内容匹配，R0 为 5/7；但 R1 的回答短语命中率没有提升。R1 有 4/7 条回复包含伪造的工具调用标签，且 Validation Workflow 没有开放工具执行。这是下游回答/工具协议问题，不能由检索命中率掩盖。
- 所有回答指标均为预先存在的 Validation 输出；没有据此调参。Test Split 未执行、未评分、未用于调参。当前 suite loader 会读取并校验完整 JSON 文件，再按指定 split 筛选；因此文件 I/O 层面没有物理隔离 Test 场景。本轮未检查或使用 Test 场景内容。
- 不得把 Phase 2.2 指标复用为本阶段结果。Test Split 未执行、未用于调参、未修改。
- `xinqiaoai.xyz:15808` 不是 localhost 或私有局域网地址，本阶段只能称为外部托管 Endpoint，不能称为本地推理。
- Test Split 仍未读取用于调优、未运行、未修改。
