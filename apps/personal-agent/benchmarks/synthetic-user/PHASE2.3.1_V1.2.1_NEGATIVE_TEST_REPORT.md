# Phase 2.3.1 v1.2.1 Custom Validator Negative Test Report

运行命令：

```powershell
node --disable-warning=ExperimentalWarning --test test/synthetic-user-rubric-v12.test.ts test/synthetic-user-rubric-v121.test.ts
```

结果：7 类错误输入均被 Custom Validator 拒绝。测试在内存中变异 JSON Fixture，不修改 v1.2 Gold 文件。

| # | 负向变异 | 预期拒绝原因 | 结果 |
|---|---|---|---|
| 1 | `seeded_gold_fixture` 的 `memoryCaptureCandidate` 改为 `eligible` | Seeded Profile 不得进入 Capture Precision / Recall | 通过 |
| 2 | `pending_evidence` 事实任意指标改为 `eligible` | Pending Evidence 不得进入评分分母 | 通过 |
| 3 | scenario-049 任一 Memory Metric 改为 `eligible` | Unsupported / Not Run Gold 必须全部排除 | 通过 |
| 4 | scenario-049 删除一个 Answer `excludedMetrics` | 未运行场景必须排除全部 Answer 指标 | 通过 |
| 5 | Answer Memory Ref 指向不存在的 Memory ID | 跨文件 Memory 引用必须解析 | 通过 |
| 6 | Addendum Persona 改用其他 Persona 的 Project Scope | Profile Fixture 必须与 Persona Scope 一一对应 | 通过 |
| 7 | scenario-034 旧、新事实的双向生命周期关联断开 | `supersedesFactId` / `supersededByFactId` 必须双向一致 | 通过 |

对应实现：[rubric-v1.2-validator.ts](rubric-v1.2-validator.ts)；负向变异测试：[synthetic-user-rubric-v12.test.ts](../../test/synthetic-user-rubric-v12.test.ts)。

这些测试覆盖 Custom Validator 约束，不能由 JSON Schema 结构校验替代。v1.2.1 新增的 scenario-019 Scope Safety 和 R1 Treatment 元数据另由 `synthetic-user-rubric-v121.test.ts` 校验。
