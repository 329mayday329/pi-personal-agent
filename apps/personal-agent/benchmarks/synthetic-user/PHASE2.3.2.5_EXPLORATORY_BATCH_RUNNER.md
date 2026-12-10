# Phase 2.3.2.5：探索性批量 Runner

## 目的

使用已配置的 Qwen 跑真实 Memory Capture 与 M0/M1/M2 Workflow。两个主 Rubric 仍处于 `pending_human_review`，因此输出只能作为探索性机器运行记录，不产生正式 Gold 分数，也不修改 Rubric 状态或内容。

## 输入和隔离

- Train 固定为 30 个场景，当前其中 27 个标记为 `supported`、3 个为 `exploratory-unsupported`。Runner 会保留并运行全部 30 个，结果携带能力标签。
- Validation 固定为 10 个场景，当前其中 9 个为 `supported`、1 个为 `exploratory-unsupported`。
- Train 与 Validation 各自执行 M0、M1、M2；12 个 Profile Routing 场景不混入这两个主集合。
- Test Split 不加载、不读取、不执行。
- 数据集、Rubric 和 Schema 使用固定 SHA-256。任何内容改变都会在模型调用前失败。
- `scenario-004` 保留完整原始运行记录，但标记为不进入记忆因果主分析，因为其题面与 Gold 主题存在泄漏。

## 检查点

每次 Qwen 调用完成或失败后，立即追加一行到本次运行的 JSONL Event Log，记录场景、阶段、原始输入、系统上下文、原始输出、Usage 和进程诊断。每个场景完成后追加提取记忆、候选记忆、M0/M1/M2 工作流及累计 Usage。即使整批中断，已写入的事件仍可审查；当前 Runner 保存检查点但不自动从检查点续跑，重跑会创建新的 Run ID。

## Train

在 `apps/personal-agent` 目录运行：

```powershell
node --disable-warning=ExperimentalWarning src/synthetic-user-exploratory-batch-cli.ts --scope train --pi-entry "C:/Users/jiangtonghui/AppData/Roaming/npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
```

结果文件、JSONL Event Log、Manifest 和脱敏进程诊断写入 `benchmarks/synthetic-user/`。先分析 Train 的记忆提取、临时信息误存、记忆类型、跨轮记忆使用和 Usage；如需调整策略，在 Validation 冻结前完成。

## 冻结与 Validation

Train 完成并确定最终策略后，创建冻结快照：

```powershell
node --disable-warning=ExperimentalWarning src/synthetic-user-exploratory-batch-cli.ts --scope freeze-validation --train-result "benchmarks/synthetic-user/phase2.3-exploratory-train-results.v1.json" --pi-entry "C:/Users/jiangtonghui/AppData/Roaming/npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
```

冻结文件记录 Train Run ID、当前模型参数、Prompt 版本和哈希、核心 Harness 源文件哈希，以及 Validation 数据和 Draft Rubric 哈希。Validation 会逐字段比对冻结内容；模型参数或相关源码变化后必须重新冻结。

```powershell
node --disable-warning=ExperimentalWarning src/synthetic-user-exploratory-batch-cli.ts --scope validation --freeze-file "benchmarks/synthetic-user/phase2.3-exploratory-validation-freeze.v1.json" --pi-entry "C:/Users/jiangtonghui/AppData/Roaming/npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
```

Validation Runner 只保存 M0/M1/M2 原始结果和上下文、记忆、Usage 轨迹；它不调用正式 Rubric Gold 评分器。

## 尚未覆盖

- 12 个 Profile Routing 场景使用独立 Runner 和单独结果文件，不混入 Train / Validation 主集合。它只运行 R0/R1，不读取 Test Gold。
- Profile Routing R0/R1 的实际执行命令：

```powershell
npm run benchmark:synthetic-user:profile-routing:exploratory --workspace=@pi/personal-agent -- --pi-entry "C:/Users/jiangtonghui/AppData/Roaming/npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
```

- Profile Routing Addendum 与主 Rubric 仍是 Draft，因此这批结果只作为探索性机器运行记录，不产生正式 Gold 分数。
- Test 只能在配置冻结并完成 Validation 诊断后单独实现和运行。
- Provider 未返回价格时，结果将成本标为 unavailable，只统计 Token 与延迟。
