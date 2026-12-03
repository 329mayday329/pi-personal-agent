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

`GET` 可查看当前偏好，`DELETE` 可撤销。发送消息时设 `"taskKind":"java-research"`，网关将在本轮开始时读取一次偏好，将计划交给 Pi。普通对话不会加载这份配置。

用 `--repository <目录>` 启动后，可以在 Java 分析的 `sourcePaths` 字段或网页的文件框里指定相对路径。每轮最多读取 8 个仓库内 `.java` 文件，单个上限 32 KiB。所选文件的路径和正文会随本轮消息进入 Pi 会话，并交给配置的模型。请只选择允许发送给该模型的文件。

## 异步事件

`POST /v1/events` 接收 `{"sourceId":"manual-1","sessionId":"<已有会话>","message":"分析"}`，可附带相同的 `taskKind` 和 `sourcePaths`。持久化完成后返回 `202` 和内部事件 ID，从 `GET /v1/events/<id>` 查询进度和结果。重复 `sourceId` 返回首次提交的记录。

本地 Worker 每次认领一条事件。空闲时不调用模型，进程重启后可继续处理排队项或超期认领项。当前投递为至少一次，若进程在 Pi 写入会话之后、事件结果落库之前中止，重试可能再执行一次文本轮次。

`POST /v1/timers` 可提交 `sessionId`、`message` 和 `dueAt`（Unix 毫秒）。省略 `repeatMs` 时仅执行一次，指定周期时恢复后将错过的多次触发合并成一次。`GET /v1/timers/<id>` 的 `lastEventId` 可用于查询最近一轮，`DELETE` 停止尚未入队的后续触发。

对于异步事件和定时任务，可加 `"notify":true`。非空结果和事件完成状态会在一个事务中保存。`GET /v1/notifications` 读取待确认通知，`POST /v1/notifications/<eventId>/acknowledge` 确认已读。默认只保留可查询的事件结果。外部渠道仍待接入。

## 轨迹与反馈

同步消息响应包含 `traceId`。`GET /v1/trajectories` 返回最近 100 条执行轨迹，异步运行可通过 `eventId` 关联。记录任务类型、实际读取的偏好快照、请求的源码文件数、耗时和结果状态。提示词和回答由 Pi 会话保存。

在成功的 Java 分析后，可对 `/v1/trajectories/<traceId>/feedback` 执行 `PUT`。提交一项或多项明确偏好，例如 `{"architectureFirst":true,"conciseCode":false}`，省略的字段不参与统计。`true` 表示希望以后采用这项策略，`false` 表示明确不希望。

## Java 策略进化

`POST /v1/evolution/java-research` 读取最近 30 条带明确反馈的成功 Java 运行。较早的 20 条生成候选，最近的 10 条只做验证。每项学习须至少有 5 条训练标签且达到 75% 共识。每项候选变更须有至少 3 条留出标签，匹配率至少 70%，并高于现行策略。候选通过时在同一事务内发布。

`GET /v1/evolution/java-research` 可查看当前版本、候选审核以及训练和验证轨迹编号。`PUT /v1/evolution/java-research/active` 可选择以前通过验证的 `{"version":1}`，或用 `{"version":null}` 停用。新任务才加载新版本，手工保存的偏好随时优先。

当前评估比较策略字段和历史偏好标签。固定真实仓库、同预算的模型输出和成本对照属于路线图中的实验阶段。

## 验证

```powershell
node --test apps/personal-agent/test/*.test.ts
```

测试用模拟 Pi 子进程覆盖持久化续接、会话隔离、并发限制与运行失败后的恢复，无需模型凭证。
