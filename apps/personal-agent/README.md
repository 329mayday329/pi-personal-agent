# Pi Adaptive Personal Agent

首个切片提供本地 HTTP 网关和可续接的 Pi 文本会话。目标架构及后续验收见 [路线图](ROADMAP.md)。

## 启动

需要 Node.js 24 或更新版本、已安装或构建的 Pi CLI，以及 Pi 中已配置的模型。`--pi-entry` 指向 Pi 包 `bin.pi` 对应的 JavaScript 文件。下面以 PowerShell 和 npm 安装的 Pi 为例。

```powershell
$env:PERSONAL_AGENT_TOKEN = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$piRoot = Join-Path (npm root -g) '@earendil-works/pi-coding-agent'
$piPackage = Get-Content -Raw (Join-Path $piRoot 'package.json') | ConvertFrom-Json
$piEntry = Join-Path $piRoot $piPackage.bin.pi
node apps/personal-agent/src/main.ts --pi-entry $piEntry
```

默认监听 `127.0.0.1:8795`。打开 [本地 Web 入口](http://127.0.0.1:8795/) 并填写网关令牌。会话 ID 留空时创建新会话，填写已有 ID 可续接。

HTTP 客户端用 `Authorization: Bearer <PERSONAL_AGENT_TOKEN>` 认证。`POST /v1/sessions` 返回 `sessionId`，`POST /v1/sessions/<sessionId>/messages` 接收 `{"message":"你好"}` 并返回 `reply`。同一会话并行提交会返回 `409`。

默认数据目录为 `.artifacts/personal-agent`。网关用 SQLite 保存会话标识，Pi 将会话写入同目录下的 `pi-sessions/`。保留同一数据目录和 Pi 工作目录即可在重启后续接。此切片为单用户、单进程服务，执行文本轮次时关闭了工具、扩展和 MCP 接入。

## Java 研究偏好

通过 `PUT /v1/preferences/java-research` 保存明确偏好。接口接收四个布尔字段。

```json
{"architectureFirst":true,"traceCalls":true,"conciseCode":true,"interviewSummary":true}
```

`GET` 可查看当前偏好，`DELETE` 可撤销。发送消息时设 `"taskKind":"java-research"`，网关将在本轮开始时读取一次偏好，将计划交给 Pi。普通对话不会加载这份配置。当前分析使用用户随消息提供的材料，仓库工具在持续执行阶段接入。

## 验证

```powershell
node --test apps/personal-agent/test/gateway.test.ts apps/personal-agent/test/memory-engine.test.ts
```

测试用模拟 Pi 子进程覆盖持久化续接、会话隔离、并发限制与运行失败后的恢复，无需模型凭证。
