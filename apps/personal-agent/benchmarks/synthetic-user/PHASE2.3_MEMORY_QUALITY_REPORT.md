# Phase 2.3 记忆质量优化报告

## 状态

**Train v3 已冻结，唯一一次 Validation 已完成。**

Phase 2.3 运行前核对到模型配置为 `xinqiaoai/qwen4`、`openai-completions`、`xinqiaoai.xyz:15808`、128,000 Context、reasoning 开启，Pi Runtime 1.6.0。该 Host 不属于 localhost 或私有局域网。凭证更新后的最小合成请求先返回 HTTP 401，后续重试返回 `OK`。Train v1 的 3 个提取失败源于 Claim Review JSON 格式；v2 把非法响应保留为待复核，但仍有较高的格式错误率；v3 精简输出协议后格式错误降为 0。未记录、显示或提交任何凭证。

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
| Train v1 | 27 场景、84 个 Capture 回合、81 个 Workflow；3 个提取回合失败 |
| Train v2 | 27 场景、84 个 Capture 回合、81 个 Workflow；无提取失败；54 次 Claim Review 中 26 次格式错误，18/38 条候选待复核 |
| Train v3 | 27 场景、84 个 Capture 回合、81 个 Workflow；无提取失败；63/63 次 Claim Review 可解析；48/48 条候选通过支持审核；3 条仍待所有者审批 |
| Validation Capture | 9 场景、28 回合；0 个提取失败；13/13 Quote 是本轮来源文本中的连续原文 |
| Claim Support Review | 15 接受、1 含糊待复核、0 格式错误；同模型辅助审核，不是独立 Ground Truth |
| Validation Candidates | 13 条；2 条等待所有者审批；候选 Precision / Recall / F1 未评分 |
| M0 / M1 / M2 Fact accepted-phrase 命中 | 1/10、1/10、2/10 |
| M0 / M1 / M2 Required Element 命中 | 1/10、0/10、2/10 |
| R0 / R1 Fact accepted-phrase 命中 | 3/8、1/8 |
| R0 / R1 Required Element 命中 | 2/7、1/7 |
| Strict exact Gold Memory retrieval (title + content) | M0 0/10、M1 0/10、M2 7/10、R0 5/7、R1 7/7 |
| scenario-009 / 029 / 034 真实模型观察 | 009 提取阶段结果但漏掉长期目标；029 提取练习结果；034 提取新偏好但回答未明确说明待审批 |
| Procedural 门槛 | scenario-044 只有 1 个独立场景；未晋升为 Procedural，保持安全门槛 |
| Unsupported Detail / Sensitive Ask | 未评测 |
| Train v1 模型用量 | 303 个 Usage 事件；输入 163,359、输出 150,950、总计 398,954 Token；费用 unavailable |
| Train v2 模型用量 | 234 个 Usage 事件；输入 151,073、输出 111,832、总计 301,207 Token；费用 unavailable |
| Train v3 模型用量 | 264 个 Usage 事件；输入 186,037、输出 116,744、总计 331,884 Token；费用 unavailable |
| Validation 模型用量 | 95 个事件；输入 73,285、输出 37,264、总计 114,372 Token；费用 unavailable |
| Test Split | 未执行、未评分、未用于调参；loader 仍会读取完整 suite JSON 后按 split 筛选 |

Train v3 已冻结为 Prompt/Profile v2.3.2。Train 的 48 条候选通过同模型辅助 Claim Review，不等于独立 Ground Truth 或用户审批；3 条仍按规则等待所有者审批。

Validation 的 Fact / Required Element 分数按套件登记的 `acceptedPhrases` 做子串匹配，不是语义裁判。登记短语没有覆盖所有自然改写：scenario-019 的回答把偏好写成“路线描述需标出**步行时间**和**无障碍情况**”，scenario-034 写成“制度条文与操作建议分栏呈现”，语义接近标注但没有命中当前唯一短语。因此这些分数只能解释为字面命中，不能直接当语义事实准确率。另一方面，scenario-034 的回答也没有说更新仍待用户审核；R1 有 4/7 回复输出了伪造的工具调用文本，而运行时没有执行工具。Profile 检索命中没有转化成稳定的任务完成表现。

当前 Validation 没有证明下游回答质量提升。Candidate Precision / Recall / F1 未给出：数据集没有为记忆内容标注可接受改写，同模型 Claim Review 也不能代替独立标注。Test Split 未执行、评分或用于调参；不过 suite loader 会读取完整 JSON 做结构校验，再筛选 Validation，因此文件访问层面没有物理隔离 Test 场景。

## 验证

- `npm run check`：通过。
- `synthetic-user-claim-support.test.ts`：6/6 通过。
- `git diff --check`：通过。
- 完整模型评测：Train v1/v2/v3 与唯一一次 Validation 均已保存；没有调用 Test Split。
