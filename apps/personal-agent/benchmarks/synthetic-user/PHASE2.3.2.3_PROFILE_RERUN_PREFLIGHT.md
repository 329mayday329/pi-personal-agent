# Phase 2.3.2.3 Qwen R0/R1 复测 Preflight

## 状态

只读 Preflight 已完成，正在等待明确授权。当前没有调用 Qwen，没有生成新的 Run ID，也没有读取 Test Split 或 Test Gold。

授权短语必须是：`批准重新运行 Qwen R0/R1`。

## 冻结输入核对

| 输入 | 当前版本 / 状态 | SHA-256 | 结果 |
| --- | --- | --- | --- |
| Profile Routing Addendum | v1.2.1 Draft，pending_human_review | `b3c858ec69f5489e5f31571704ec2399046b959b67371a263811fde63bdd56eb` | 与执行说明一致 |
| Rubric Schema | v1.2.2 | `942077a5d899ab03f9c97089e5d3cecd3cb1d8c2197e56e4ee73db526c0e5537` | 与执行说明一致 |
| Answer Quality Rubric | v1.2.2，pending_human_review，finalScoresAllowed=false | `090e20ce9ed9fe5a2dc3f9a10fe903696b36ed319c5f2dc49092ff4f7fcd0fa8` | 与执行说明一致 |
| Memory Gold Rubric | v1.2.0，pending_human_review，finalScoresAllowed=false | `5a862a170df7f423aa13f92b1a0cbcbb30d743f2e96f67e001855f208dacc424` | 与执行说明一致 |

`profile-route-009` 属于 `addendum-persona-009`，运行 Scope 为 `synthetic-addendum-persona-009`，Task Kind 为 `conversation`。固定请求与 Fake Runtime 一致，Request Hash 为 `2384c04df0f611dfac365af4a55d7a6413134478ad738c63545612db4d201b60`。R1 使用 `profile-routing-adapter-v1`，配置 Hash 为 `86b71bd941d2c7bbfe679c58450f67047e1b6b3c535c4a8704f1276eaf696acb`。

Hash Separation 修复相关源文件与上一阶段记录的 SHA-256 全部一致。完整源文件指纹、冻结输入和 Fake Runtime 对照值记录在 [Preflight Manifest Draft](phase2.3.2.3-profile-rerun-manifest.draft.json) 中。

## Fake Runtime 基线

Phase 2.3.2.2 的报告和结果文件存在，SHA-256 已记录。其 `profile-route-009` R0/R1 配对满足：请求、Base Prompt、Project Scope、Context Budget Policy 和非记忆 Block 相同；R0 无记忆注入；R1 只注入当前 Persona Profile；Non-memory Context Hash 相同，Memory Context Hash 与完整 Packet Hash 不同；两组 Memory Index Version 都是 1。Test Gold 未读取，真实模型调用为 0。

六个定向测试共 55 项通过，`git diff --check` 通过。根目录 `npm run check` 的 TypeScript、依赖、导入和入口图检查通过；最终 Browser Smoke 因沙箱不能访问父目录而失败，报告仍标记为 blocked，没有修改配置绕过。

### 阶段 A 验证

- 新 Runner 与 4 个相关测试文件合计 61 项通过，覆盖 Benchmark Runtime、Hash Separation、R0/R1 Fake Workflow 和授权门禁。
- 实际 CLI Dry Run 通过：仅 2 次 Fake Workflow，真实模型调用 0 次，`testSplitAccessed=false`；Qwen 非凭证配置核对通过。
- 直接对 `apps/personal-agent/tsconfig.json` 执行 TypeScript 检查时，Runner、CLI 和新测试没有类型错误；检查仍被其他既有/前序阶段文件的类型错误阻断。
- 根目录 `npm run check` 的 Biome、依赖、导入、入口图、install-lock、根 TypeScript 和 examples 检查通过。最终 Browser Smoke 因沙箱拒绝访问父目录 `..`，且无法解析 `scripts/browser-smoke-entry.ts` 而失败。
- `git diff --check` 通过；最终提交前会再检查暂存区中的本次文件。

## 模型与遥测

本地配置的非凭证字段核对结果：`xinqiaoai / qwen4 / openai-completions / xinqiaoai.xyz:15808 / Pi 1.6.0 / 128000 / reasoning=true`。Temperature、Seed、Max Output Tokens 均未配置。配置密钥和认证材料没有写入产物。

真实 Runtime 使用显式加载的 `synthetic-user-benchmark-telemetry.mjs` 扩展；Runtime 通过 `--no-tools`、`--no-mcp` 禁止模型工具和 MCP。扩展不注册工具，而是在 Pi 生命周期事件中采集注册工具清单、模型可见工具、结构化工具调用及执行计数；Runtime 通过 IPC 接收这些数据，并记录 Usage 和脱敏的子进程诊断。Telemetry 实现及对应测试的 SHA-256 也在 Manifest 中。

## 专用 Runner 阶段 A

现有 `benchmark:synthetic-user:phase2.3` CLI 不能用于本阶段：它按整个 `validation` split 执行场景 Capture 和 M0/M1/M2 工作流，并遍历全部 12 个 Addendum 场景，不支持只选 `profile-route-009`；同时它会检查 Addendum 已获批准，而当前 Draft 仍为 `pending_human_review`。因此本次不运行该命令，也不运行任何可能带出额外 Capture 或模型调用的入口。

新增的 `synthetic-user-profile-rerun-runner.ts` 复用 `addAddendumProfileFixture`、`runAddendumRoutingWorkflow`、Benchmark Runtime、Telemetry、Process Diagnostics 和 Context Hash Helper。Dry Run 使用单个内存 Memory Store：先 Seed 一条 Persona Profile，再执行 R0 和 R1；中间对 Index Version 与 Store Snapshot Hash 做比对。Runner 不加载 Test Split，也不调用 Connectivity、Memory Capture、Claim Support Review 或完整 Validation。

专用 CLI 默认运行 Fake Runtime Dry Run，不创建真实 Run ID，不启动 Pi，也不发送模型请求。当前实际命令已通过：

```powershell
Set-Location C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent
node --disable-warning=ExperimentalWarning src/synthetic-user-profile-rerun-cli.ts --scenario profile-route-009 --dry-run
```

Dry Run 结果：`status=passed`、`readyForExecution=true`、Fake Workflow 2 次、真实模型调用 0 次、Test Split 未读取。R0 保持 L0 且不注入记忆；R1 从 L0 切到 Profile-only L1，只注入当前 Persona Profile；两组的 Store Snapshot、Index Version、Context Budget Policy 和非记忆 Block（含裁剪元数据）相同，Non-memory Context Hash 相同，Memory Context Hash 与 Full Context Packet Hash 不同。

Fake Runtime 没有启动 Pi 子进程，因此 `pureNoToolModeProven=false`，也没有真实 Usage 或 Process Diagnostics。阶段 B 的 R0 会先通过真实 Runtime Telemetry 核验工具清单、Usage、进程关联和日志脱敏；任何核验失败都会阻止 R1。

`--execute` 仅在后续阶段使用。它要求由 Codex 根据本轮对话授权设置精确短语环境标记，并要求操作者在终端再次输入 `批准重新运行 Qwen R0/R1`；任一授权缺失时会在预检和模型运行前拒绝。获得授权后，CLI 仍先重新核对模型配置、冻结输入和完整 Fake Runtime Dry Run，再开始 R0/R1。真实执行的正式产物使用新的固定路径并以独占创建方式保护，不覆盖旧结果。

### Runner 文件指纹

| 文件 | SHA-256 |
| --- | --- |
| `src/synthetic-user-profile-rerun-runner.ts` | `c4cab8615b3a50a264c2afe501e96e4e5fc9909d79de668a494da20b82a6abd0` |
| `src/synthetic-user-profile-rerun-cli.ts` | `73be1b4d6f66898f50fab3718c6d2ffa19c2dcce58de48c9f016e777604f3d6d` |
| `test/synthetic-user-profile-rerun-runner.test.ts` | `726566bf0f8b0870e76ba0458613d41122e7a7e2a4075e4ed774a1b9c5c7dde2` |

## Git 与产物

Preflight 时 Git 分支为 `main`，HEAD 为 `9f6dca403fb7e4568d49a47802dd9fa7ba0c9048`。工作区已有 13 个已修改文件和 59 个未跟踪文件；没有执行 Git 写操作。三个正式 Run 输出路径和两个 Preflight 输出路径在生成前都不存在，因此不会覆盖历史结果。

正式结果文件尚未生成。Rubric 仍保持待人工审核状态，不做正式 Gold 评分。本阶段也不运行 Connectivity、Memory Capture、Claim Support Review、完整 Validation 或 Test Split。

**阶段 A 已完成。等待你明确回复 `批准重新运行 Qwen R0/R1` 后，才进入阶段 B。当前没有创建真实 Run ID、没有启动 Pi、没有发送 Qwen 请求，也没有读取 Test Split / Test Gold。**
