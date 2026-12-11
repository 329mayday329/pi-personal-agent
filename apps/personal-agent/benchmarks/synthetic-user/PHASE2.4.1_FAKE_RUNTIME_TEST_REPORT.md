# Phase 2.4.1 Fake Runtime 回归报告

## 结果

- 测试：`node --test apps/personal-agent/test/synthetic-user-phase24-selective-runner.test.ts`
- 结果：15 项通过，0 项失败。
- 15 项测试共记录 76 次 Fake Runtime 请求；这些请求来自相互隔离的测试 Run，不是一个批次。
- Qwen / 真实 Provider 请求：0；Pi Runtime 进程：0；Judge 请求：0。
- 完整 Train Dry Run：硬阻断。预估新增 33–45 次，最大允许 43 次；Capture 需要 4 次，但子预算为 2 次。

## 调用门禁验证

| Stage | Fake Runtime 实际尝试数 | 硬上限 | 覆盖方式 |
|---|---:|---:|---|
| Capture | 2 | 2 | 两条 Capture 失败回合重跑；超额候选完整保留并阻止 Review |
| Claim Support Review | 12 | 12 | 六个候选各两次审核请求，下一请求被预算门禁拒绝 |
| M0 Workflow | 9 | 9 | 仅执行计划中需要重跑的 M0 场景，并检查无 Gold / Capture 记忆泄漏 |
| M1 Workflow | 11 | 11 | 使用测试专用的 Capture 兼容性 Fixture 验证 Provider 边界预算；不代表真实 Train 结果 |
| M2 Workflow | 9 | 9 | 仅执行需要重跑的 M2 Gold 上界场景 |
| Judge | 0 | 0 | Runner 没有 Judge 调用路径 |
| 单 Run 总预算 | 43 | 43 | 完整 Train 在模型调用前因 Capture 子预算和 45 次最大预算而硬阻断 |

## 回归覆盖

- 历史 Capture、Review、Workflow 的阶段隔离和兼容性复用。
- 完整 Train 计划超预算时，在创建 Run 或调用 Fake Runtime 前拒绝执行。
- 场景白名单和 Stage 白名单只触发所选任务。
- 3 个 unsupported 场景保持 `not_run`，Dry Run 只加载 Train Split。
- Capture 超过 3 个候选时保留原始响应，阻止 Review 和 M1。
- 与 `MustNotStore` 标注精确匹配的候选不进入 Review 或 M1。
- M1 使用 `benchmark_oracle_approved` 与 `approvalAuthority=benchmark_only_oracle`；原始 `oracle_approved` 单独记录。
- 已完成请求恢复时不重复调用；失败请求不自动重试；中断状态不明时不重发。
- Checkpoint 输入指纹改变时拒绝复用。
- M0 检查注入记忆、可见 Gold / Capture 内容均为空。

## 仓库检查

`npm run check` 的 Biome、依赖、TypeScript 导入、Entry Graph、安装锁和 TypeScript 检查均通过，Biome 没有改写文件。最后的 Browser Smoke 检查未通过：

```text
Cannot read directory "..": Access is denied.
Could not resolve "./scripts/browser-smoke-entry.ts"
```

失败发生在沙箱拒绝读取上级目录后；本报告未将该检查标为通过。
