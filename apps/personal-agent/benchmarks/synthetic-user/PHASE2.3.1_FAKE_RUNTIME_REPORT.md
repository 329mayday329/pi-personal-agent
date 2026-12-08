# Phase 2.3.1 Fake Runtime 回归报告

状态：通过。仅使用合成数据和确定性 Fake Runtime；未调用 Qwen、未运行真实 Agent 评测，未打开、解析或运行 Test Split。

## 验证范围

定向回归覆盖两种历史 Accounting Schema、顶层与嵌套调用关联、Comparison Summary 计数、工具协议与伪调用检测、Split Loader 文件边界、Validation Addendum、Rubric 结构、M0/M1/M2 与 R0/R1 处理记录，以及 Benchmark Fake Runtime 工作流。

运行的测试文件：

```text
test/synthetic-user-accounting.test.ts
test/synthetic-user-tool-protocol.test.ts
test/synthetic-user-split.test.ts
test/synthetic-user-profile-routing-addendum.test.ts
test/synthetic-user-rubric-builder.test.ts
test/synthetic-user-phase231-fake-runtime.test.ts
test/synthetic-user-benchmark-runtime.test.ts
test/synthetic-user-claim-support.test.ts
```

结果：57 个测试通过，0 失败。

## 关键断言

- Accounting 分别核对旧 Pilot 的 31 条 runs / 27 条普通 Workflow / 4 条 R0-R1 对照 / 52 个主账 Usage Event，以及 Phase 2.3 的 41 条 Workflow / 95 个顶层 Usage Event；不合并两批统计。
- 顶层调用是 Usage 总账；嵌套 Workflow 调用只做关联校验，`retrievalComparisons` 不计入模型调用。
- Benchmark 工具遥测断言模型可见工具数和实际执行数均为 0。伪工具标记仅识别为普通文本，不触发工具执行。
- Addendum 的 8 个独立 Validation 场景均由 Fake Runtime 建立实际记忆 Fixture；R0 保持生产路由，R1 对符合条件的 L0 请求应用 Benchmark-only Profile L1。测试逐场景核对 R0 不注入 Profile、R1 检索 Profile 记忆。
- M0 检查最终上下文，不允许注入目标记忆、Gold 记忆或已提取记忆。M1 明确记录 `oracle_approved`，不伪称用户审批；M2 标记为 Gold Oracle 上界。
- Gold Rubric 包含 44 条记忆原子事实和 18 个答案场景，仍处于 `pending_human_review`，且 `finalScoresAllowed=false`。
- Split Loader 的测试确认 Validation 使用独立物理文件，并拒绝全量 Suite / Test 文件路径。该测试没有读取 Test Gold。

## 验证限制

- 这组回归证明协议、边界和确定性 Fixture 工作，不代表 Qwen 的答案质量、记忆效果或统计显著性。
- Rubric 和 Profile Routing Addendum 仍待人工审核；目前没有最终 Precision、Recall、F1 或答案质量分数。
- 本阶段没有运行 scenario-004 的独立诚实性检查，也没有调用 Qwen 或启动 Test Split。
- 根目录 `npm run check` 已通过，完整输出以该次执行为准；本报告没有截断检查输出。

## 后续门禁

先由用户审核 [memory-gold-rubric.v1.json](memory-gold-rubric.v1.json)、[answer-quality-rubric.v1.json](answer-quality-rubric.v1.json) 与 [profile-routing-addendum.v1.json](profile-routing-addendum.v1.json)，再明确批准 Train Smoke 和 Validation 复测。Test Split 继续冻结。
