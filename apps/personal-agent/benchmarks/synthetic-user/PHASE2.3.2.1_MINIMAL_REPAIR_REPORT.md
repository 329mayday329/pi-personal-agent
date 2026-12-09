# Phase 2.3.2.1：最小连通性修复验证

## 结果

Qwen `xinqiaoai/qwen4` 的最小真实请求已成功。Pi 返回 `连接诊断成功。`，退出码为 `0`，收到 1 个 Usage 事件，没有模型错误或 stderr。

## 修复内容

- Usage 的 `tokens` 允许为 `0`。Pi 的 `Usage.totalTokens` 类型允许零值；之前的正整数校验会把合法 Usage 误报为 IPC 协议错误。
- Telemetry 扩展把 Pi assistant 错误消息通过 IPC 传给 Runtime。Runtime 现在会保留脱敏后的 provider 错误，而不是只报告子进程退出码。
- 增加零 Token Usage、模型错误脱敏和 telemetry 错误事件的回归测试。

## 真实调用记录

| 尝试 | 执行环境 | 结果 |
| --- | --- | --- |
| 1 | 当前 Codex 沙箱 | 本机 socket 连接被 `EACCES` 阻止；无 Usage、无回复，未收到服务端响应。`processRunId`: `816d4dc2-035a-4968-aa1e-9c8d17176b32` |
| 2 | 用户已授权的网络执行环境 | 成功；回复为 `连接诊断成功。`，Usage 事件数为 1，`requestStarted` / `requestCompleted` / `modelReplyReceived` 均为 `true`。`processRunId`: `12844e00-ab04-4de4-a3b8-ba549180fcd8` |

调用使用临时 Pi agent 配置目录，只复制本机已配置的 `xinqiaoai` Provider；临时目录已清理。凭证未写入报告或工作区。

## 验证

- Runtime 与进程诊断定向测试：18 项通过。
- Telemetry 扩展语法检查：通过。
- `git diff --check`：通过。
- `npx tsc --noEmit -p apps/personal-agent/tsconfig.json`：仍有 20 项既有诊断，均位于其他任务套件、Accounting、Claim Support、Phase 2.3 Runner 及对应测试文件；本次修改的 Runtime、Telemetry 和测试文件没有新增诊断。
- 根目录 `npm run check`：沙箱内首次运行在 browser smoke 阶段因无法读取父目录而失败；在允许文件访问的执行环境重跑后通过。Biome 检查了 2,869 个文件，没有改写文件。

原始 Phase 2.3.2.1 是无模型请求的诊断阶段；本文件记录其后的修复验证，不改变原阶段的执行范围。
