# Phase 2.3.2.4：Profile Routing 探索性复测报告

## 运行范围

- 日期：2026-12-10
- 模型：Qwen4（通过本机 Pi 配置调用）
- 数据：Profile Routing Addendum v1.2.1 Draft 的 12 个场景
- 对照：每个场景各运行一次 R0 和 R1，共 24 个 Workflow / 24 次模型调用
- 结果类型：探索性机器运行；未加载 Test Gold，未运行正式 Gold 评分器
- Addendum SHA-256：`b3c858ec69f5489e5f31571704ec2399046b959b67371a263811fde63bdd56eb`
- Schema SHA-256：`942077a5d899ab03f9c97089e5d3cecd3cb1d8c2197e56e4ee73db526c0e5537`

## 运行结果

| 指标 | R0 | R1 |
|---|---:|---:|
| 场景数 | 12 | 12 |
| 注入 Profile 记忆 | 0 / 12 | 12 / 12 |
| 输入 Token（Provider 报告） | 7,431 | 8,978 |
| 输出 Token（Provider 报告） | 9,181 | 10,385 |
| Provider 总 Token | 17,288 | 19,363 |
| 平均 Workflow 延迟 | 7.923 秒 | 8.608 秒 |

- 12 / 12 配对通过全部 10 项运行门禁：请求和基础 Prompt 一致、非记忆上下文一致、Profile 注入后记忆及完整上下文变化、记忆存储未被改写、项目作用域隔离、未执行或声称执行工具。
- R0 的 12 个工作流均未注入目标记忆；R1 的 12 个工作流均只注入对应场景的 Gold Profile，且记忆归属项目与场景项目一致。
- 12 / 12 对回答文本均发生变化，说明两组实际使用了不同上下文。抽样可见 R1 在 Python 日程中采用每天 30 分钟和一个核心练习，在会议纪要中采用“决定事项 / 行动项 / 风险”表格，在分页迁移方案中列出前置条件、验收信号和回滚条件。
- 24 次调用均未出现伪工具调用声明，真实工具调用数为 0。

## 解释边界

本轮验证了 Profile 检索、注入、作用域和上下文对照链路，不等同于“偏好应用准确率”。Draft 尚未通过人工审核，因此没有产生正式 Gold 分数；回答变化也不能单独证明回答质量提升。当前只能把部分输出作为定性样例，后续需使用已审核的独立 Rubric 评估偏好遵循与答案质量。

Provider Token 字段存在一处不一致：R0 的 `profile-route-009` 报告 `tokens=2,117`、`inputTokens=5`、`outputTokens=1,436`，差额 676；其他调用可相加一致。总 Token 为 36,651，而输入与输出字段之和为 35,975。该差额可能来自未单独落入输入 / 输出字段的 Provider 用量类别，当前尚不能确认，因此 Token 分项和成本比较需谨慎。Provider 未提供可用价格，成本记为 unavailable。

本轮使用受控 Gold Profile fixture，不是从用户真实交互轨迹中提取的 Profile。Test Gold 未加载、未读取、未执行。

## 可复现文件

- 结构化结果：`phase2.3-exploratory-profile-routing-results.v1.json`
- 原始事件与模型交换：`phase2.3-exploratory-profile-routing-events.afb72640-4a79-48bc-8241-8dece416e3d2.jsonl`
- 运行清单：`phase2.3-exploratory-profile-routing-manifest.afb72640-4a79-48bc-8241-8dece416e3d2.jsonl`
- 进程诊断：`phase2.3-exploratory-profile-routing-process-diagnostics.afb72640-4a79-48bc-8241-8dece416e3d2.jsonl`
- Run ID：`afb72640-4a79-48bc-8241-8dece416e3d2`
- 结果 JSON SHA-256：`3967f17ec78c924dfb4d013a7a1dff9954dc8ec0bded8ded645734027e133a84`
- 运行时记录 Git HEAD：`a3c63e3e2a3ef480be23170c344f90a827b65f60`；清单同时保存了本轮 13 个相关源码文件的 SHA-256。
