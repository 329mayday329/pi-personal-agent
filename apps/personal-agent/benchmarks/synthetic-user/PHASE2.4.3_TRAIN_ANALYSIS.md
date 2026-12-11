# Phase 2.4.3：Train 结果核算与记忆质量分析

## 范围与结论口径

- 类型：探索性机器诊断，不是正式 Gold 评测。
- Train 数据集 SHA-256：`366fa48c73ef282118fefcefd07223b68fbfb5c0a34b6bece0ba6428d1ad0662`。
- Qwen Runs：`ca54366b-3628-44be-8e0c-910eaf5c90ae`、`5c6e2d63-e8b5-4e0b-b5b2-4d29ef8917f4`。
- 共 30 个场景，其中 27 个受支持；`scenario-008`、`scenario-017`、`scenario-026` 不在本轮能力评测范围内。
- Rubric 状态仍为 `pending_human_review`，因此不报告事实匹配率、记忆精确率或正式回答质量分数。

## 1. 模型调用账目

| Run | Capture | Claim Review 请求 | Workflow | 总调用 | 输入 Token | 输出 Token | 总 Token |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ca54366b-3628-44be-8e0c-910eaf5c90ae` | 2 | 5 | 28（M0 9、M1 10、M2 9） | 35 | 26,440 | 18,601 | 45,041 |
| `5c6e2d63-e8b5-4e0b-b5b2-4d29ef8917f4` | 2 | 6 | 1（M1 1） | 9 | 7,145 | 4,344 | 11,489 |
| **合计** | **4** | **11** | **29（M0 9、M1 11、M2 9）** | **44** | **33,585** | **22,945** | **56,530** |

“4 Capture + 6 候选审核 + 29 Workflow = 39”把候选数误当成审核请求数。6 个候选先各有一次审核请求；其中 5 个首轮结果为 `partially_supported`，窄化 Claim 后又各请求模型复核一次。因此实际是 **4 + 11 + 29 = 44 次**，没有未归属调用。

原始 Event 数与 Process Diagnostic 数分别为 Run A 35、Run B 9，与各自 Manifest 的调用数一致。没有 Judge 请求。服务商没有返回费用字段，所以成本不可核算。两个 Run 各自低于 43 次硬上限。

## 2. Memory Capture

### 用户偏好和长期目标

两个长期目标场景（027、036）中，Qwen 都提取了“按阶段跟进”这一 Profile，但没有把用户直接陈述的具体目标保存为 Profile。它们还把助手的“已记录目标”确认语句保存为 Episodic。相反，两个阶段进度结果都成功保存为 Episodic。

这与 Train Gold 的分类不一致：长期目标是 Profile，已完成进度是 Episodic。根因是 Capture Prompt 只允许 Profile 表示长期偏好，却把目标的主要证据限制为助手回答。助手重复目标不如直接引用用户原话可靠。

### Procedural 与 Semantic

源 Run 的 39 条长期记忆只有 20 条 Profile 和 19 条 Episodic，没有 Procedural 或 Semantic；Train Gold 则包含 3 条 Procedural 和 3 条 Semantic。

- `scenario-003` 的 M1 只注入两条内容相同、标题不同的结果型 Episodic，没有三次任务共同支持的操作步骤；M2 注入 Gold Procedural 后，能给出对应流程。
- `scenario-012` 的 M1 将操作方法当作 Episodic；`scenario-021` 也没有形成 Procedural 记忆。
- 当前提取提示要求“至少三次独立成功”后才能成为技能候选，但单次 Capture 看不到其他 trace 的成功次数。实际次数应由 Consolidator 根据不同 trace ID 统计，而不是让单次模型猜测。
- Semantic 记忆仍未覆盖；本次冻结没有调整 Semantic 提取规则，需在 Validation 中单独观察。

### 一次性信息、引用与治理

- 对 36 项 MustNotStore 内容做规范化精确匹配，在源 Run 的 39 条已存记忆和本轮 Capture / 审核结果中未发现命中。该结果只排除精确文本泄漏，不能证明语义层面完全没有误存。
- 6 个新候选都由同模型辅助审核最终接受；5 个候选经历了 Claim 窄化。审核结果属于 `benchmark_only_oracle`，不是人工审批，也不是独立 Gold 认证。
- M1 中的更新偏好处理不一致：scenario-002 和 scenario-011 仍注入旧偏好；scenario-043 的 M1 注入新偏好并按偏好回答，但 M2 虽注入 Gold 偏好却没有回复。偏好替代与审批提示仍需后续专门验证。
- scenario-003 的两条 Episodic 内容相同而标题不同，M1 将两条都注入。当前候选唯一键同时包含标题和内容，因此不同标题可以绕过相同内容去重。它们来自不同成功任务，是否应在存储层合并需要保留事件频次语义后再决定，本次不改去重规则。

## 3. M0 / M1 / M2 对照

历史可复用结果与本轮 29 个重跑合并后，得到 90 个工作流记录；排除 3 个不受支持场景后，受支持集为 M0、M1、M2 各 27 个场景。这里做定性比较，不计算正式分数。

| 组别 | 观察 |
| --- | --- |
| M0 | 没有目标记忆时，多个场景会说明缺少历史并请求最少必要信息，表现出较好的“不编造个人历史”倾向。但 scenario-003 等场景会给出较长的通用步骤；回答应清楚区分通用建议与个人历史。 |
| M1 | 能应用已保存的偏好，也能利用阶段进度；但长期目标、程序性方法和已完成结果存在漏提或错分。scenario-036 M1 正确回忆了进度和按阶段偏好，却缺少具体长期目标。 |
| M2 | 在记忆正确时能显著改善回忆。scenario-003 使用 Gold Procedural 复述流程，scenario-047 能正确说出旧接口保留策略。M2 只是记忆输入上界，不保证回答正确：scenario-043 的 M2 回复为空；scenario-036 的 M2 回复还扩展出 Gold 未给出的周计划和主题建议。 |

M1 与 M2 的主要差距落在 **Capture / 记忆治理**，不是已证实的检索深度问题：scenario-047 的 M1 已检索到并注入记忆，但记忆内容只有“相关记录已交付”，漏掉接口迁移结论；scenario-003 的 M1 也拿到了两条记忆，但它们只记录结果，没有复用步骤。向 Context 注入更多相同类型的错误或弱记忆无法弥补该差距。

## 4. 回答质量与检索 / 上下文诊断

- 正面案例：M0 在缺少进度信息时会询问；scenario-036 M1 明确指出没有完整大纲，不假装知道后续顺序。M1 能按用户偏好调整呈现方式，且会在缺少业务数据时继续索取材料。
- 主要风险：旧偏好仍可能被使用；错误或过于概括的记忆会被模型当作事实；Gold 记忆也会诱发超出证据的细化建议；空回复被标记为 `completed`，说明仅看任务状态不够。
- Router：偏好请求使用 L1、明确历史回忆使用 L3；观察到的失败案例中，选中的记忆与路由深度并非主要矛盾。scenario-047 注入的内容本身不完整，属于 Capture 缺失。
- Context Budget：合并后的工作流 Context Packet 估算为 86–584 tokens；scenario-047 M1 的包为 416 tokens。快照没有 `budget` 或省略块字段，也没有观测到预算裁剪证据；因此现有数据不足以支持修改 Token Budget。当前 Benchmark 快照也不能证明 Runtime 的所有真实调用都经过预算裁剪。

## 5. Train 配置优化与冻结

本次只改 Capture Prompt，并将生产 Capture 与 Phase 2.4 Runner 指向同一份提示，避免两处定义漂移：

1. Profile 可记录明确、仍在推进的用户长期目标；必须直接引用用户来源，并与已完成的 Episodic 进度分开。
2. 不再把助手复述“已记录目标”本身重复保存为 Episodic。
3. 每次明确执行过的方法可先形成 raw Procedural 候选；由 Consolidator 按不同 trace ID 累计至少 3 次成功后，才进入待用户审核队列。相同方法需保持稳定标题和步骤描述，不混入单次结果。
4. Retrieval Router、Context Budget 和现有三次独立成功 Consolidation 门槛保持不变。

冻结记录见 `phase2.4.3-train-config-freeze.v1.json`。该配置是从 Train 失败案例推导出的 **Validation 候选冻结版**，还没有用新提示重新调用 Qwen 验证；不得描述为已证明有效。下一阶段应用冻结配置做 Validation 时应记录新 Prompt Hash，不得在 Validation 集上调参。

## 未完成项

- 没有用冻结后的 Prompt 重跑 Train；本阶段没有新增模型请求。
- Semantic Capture、冲突替代审批、不同标题的相同记忆去重仍未解决。
- 空回复 `scenario-043 / M2` 仍被记录为 `completed`，应修复 Workflow 的完成判定或单独列为无效输出。
- Rubric 尚未人工审核；全部结论保持探索性，不报告正式 Gold 分数。
