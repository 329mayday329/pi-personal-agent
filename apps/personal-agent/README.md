# Pi Adaptive Personal Agent

个人 Agent 提供本地 Web 和 HTTP API，支持仓库分析、Java 代码编辑、定时情报日报、求职邮件转日历、跨会话记忆及策略进化。本文说明现有功能的配置和接口，项目总览见 [根目录 README](../../README.md)，阶段目标见 [路线图](ROADMAP.md#阶段和验收)。

## 启动

需要 Node.js 24 或更新版本、已安装或构建的 Pi CLI，以及 Pi 中已配置的模型。先在仓库根目录执行 `npm ci --ignore-scripts`。`--pi-entry` 指向 Pi 包 `bin.pi` 对应的 JavaScript 文件。下面以 PowerShell 和通过 npm 全局安装的 Pi 为例。

```powershell
$env:PERSONAL_AGENT_TOKEN = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$piRoot = Join-Path (npm root -g) '@earendil-works/pi-coding-agent'
$piPackage = Get-Content -Raw (Join-Path $piRoot 'package.json') | ConvertFrom-Json
$piEntry = Join-Path $piRoot $piPackage.bin.pi
node apps/personal-agent/src/main.ts --pi-entry $piEntry
```

默认监听 `127.0.0.1:8795`。打开 [本地 Web 入口](http://127.0.0.1:8795/) 并填写网关令牌。会话 ID 留空时创建新会话，填写已有 ID 可续接。

HTTP 客户端用 `Authorization: Bearer <PERSONAL_AGENT_TOKEN>` 认证。`POST /v1/sessions` 返回 `sessionId`，`POST /v1/sessions/<sessionId>/messages` 接收 `{"message":"你好"}` 并返回 `reply`。消息可选携带 `projectId`，用于匹配项目级 Profile。同一会话并行提交会返回 `409`。

## 终端多轮对话

网关运行且 `.artifacts/personal-agent/gateway-token` 存在时，在 PowerShell 运行以下命令，将路径替换为项目目录：

```powershell
npm --prefix "C:\path\to\pi-personal-agent" run personal-agent:chat
```

终端默认进入 `repo-research` 模式，并使用只读项目 ID `pi-personal-agent`。它可列出授权目录、搜索和读取源码或文档；不会运行任意系统命令。连续输入消息会复用当前会话，输入 `/exit` 结束，再次运行会创建新会话。

常用命令：

| 命令 | 效果 |
| --- | --- |
| `/mode chat` | 切换到不开放工作工具的普通对话。 |
| `/mode repo` | 切换到授权项目的只读列目录、搜索和读取。 |
| `/mode java` | 只读分析授权项目中的 Java 源码。 |
| `/mode calendar` | 使用日历工具生成待审批预览；输入 `/approve` 或 `/reject` 决定是否执行。 |
| `/project <项目 ID>` | 切换到网关已配置的项目，并创建新会话。 |
| `/help`、`/exit` | 查看命令或退出。 |

仓库研究只开放 `personal_repo_list`、`personal_repo_search` 和 `personal_repo_read`。普通对话不会获得本机命令工具；终端不会把模型生成的 `<tool_calls>` 文本当作命令执行。日历操作需用户在终端明确批准，仓库写入仍走独立编码任务和测试审批流程。

应用源码仓库默认注册为只读项目 `pi-personal-agent`。其他仓库需在网关启动时通过 `--project-repository '<项目 ID>=<目录>'` 授权；该配置不会开放目录外文件。

默认数据目录为 `.artifacts/personal-agent`。网关用 SQLite 保存会话标识，Pi 将会话写入同目录下的 `pi-sessions/`。保留同一数据目录和 Pi 工作目录即可在重启后续接。服务为单用户、单进程。普通对话默认不开放工作工具；需要相关历史且授权范围内存在记忆时，只开放只读记忆搜索和读取。Java 研究与仓库分析可用的仓库工具只读且限于当前任务。

## 仓库代码编辑

启动参数 `--coding-repository 'shortlink-main=C:\path\shortlink-main'` 将项目 ID 映射到指定源码目录。当前网页没有编码任务入口。要运行带 Code、Test 和 Review 角色的编码任务，先创建会话，再用 `POST /v1/events` 提交以下请求。

```json
{
  "sourceId": "shortlink-fix-1",
  "sessionId": "<已有会话 ID>",
  "taskKind": "repo-coding",
  "projectId": "shortlink-main",
  "message": "修复统计模块的问题，选取定向回归测试并核对差异",
  "notify": true
}
```

事件返回 `id` 和 `codingRun.runId`、`codingRun.workspaceId`。用 `GET /v1/events/<id>` 看运行状态，用 `GET /v1/coding-runs/<runId>` 看计划版本和步骤。Code Agent 修改源码，Test Agent 选择测试，Review Agent 检查差异与测试回执。任务图按依赖串行执行。等待批准时事件进入 `awaiting_approval`，测试 ID 和摘要可在任务步骤或本地通知中找到。审批执行后 Worker 继续原任务，失败或审查要求补改时可重规划，已完成步骤和审批状态保存在数据库。

若只需要一轮修改，也可向 `POST /v1/sessions/<sessionId>/messages` 提交 `repo-coding` 消息。该入口使用单轮会话工具。响应中的 `workspace.id` 可作为后续同步消息的 `workspaceId`，继续同一项目的工作区。

工作区位于数据目录的 `coding-workspaces`。有 Git 历史时从已提交的 HEAD 建立基线，源码副本则创建独立的快照提交。可以读取源码、查看 Git 差异，并对 `src/main/java` 和 `src/test/java` 下的 Java 文件应用预览过的精确替换。Patch 预览只在当轮有效，已应用的源码保留在工作区。任务轨迹记录操作类别和基线。

多角色编码流程需要 Docker Desktop 的 Linux 容器引擎、Docker CLI，以及预先准备的 Maven 本地依赖仓库。选择一个包含项目所需 JDK 和 Maven 的镜像，先拉取并取得其 digest，再传入 `--coding-sandbox-image`。镜像必须使用 `名称@sha256:<64位摘要>`，运行时使用 `--pull=never`，不会自动拉取浮动标签。`--coding-maven-cache` 必须指向 Maven 的 `repository` 目录，不要指向包含 `settings.xml` 的整个 `.m2` 目录。

例如，以下命令取得 Maven 3.9.9、Temurin 17 镜像的仓库摘要；项目需要其他 Java 版本时，应换成匹配的镜像。

```powershell
$imageTag = "maven:3.9.9-eclipse-temurin-17"
docker pull $imageTag
$sandboxImage = docker image inspect --format='{{index .RepoDigests 0}}' $imageTag
node apps/personal-agent/src/main.ts --pi-entry $piEntry `
  --coding-repository "shortlink-main=C:\path\shortlink-main" `
  --coding-sandbox-image $sandboxImage `
  --coding-maven-cache "$env:USERPROFILE\.m2\repository"
```

审批时先按差异摘要建立独立测试快照，扫描凭证文件和常见密钥格式，再通过 Docker CLI 复制进容器临时文件系统；容器不挂载宿主机目录。每次运行使用隔离的 Maven 缓存副本。固定策略包括无网络、只读根文件系统、非 root 用户、移除全部 Linux capabilities、禁止提权、128 个进程、2 GiB 内存、2 核 CPU、2 GiB 工作区、1 GiB 依赖缓存、512 MiB 临时目录和 180 秒超时。测试完成后删除容器和临时文件；服务启动时会清理上次中断遗留的沙箱。

测试选择器接收模块的 artifactId 和测试类名，可加 `#方法名`。批准前应核对测试申请和差异。自动化测试使用模拟 Docker 命令；首次运行真实容器前，需要在已安装 Docker Desktop 的机器上准备固定摘要镜像和离线依赖仓库。

测试回执持久化镜像摘要、策略版本、获批代码摘要、Maven 命令模板、退出码、耗时、CPU 使用量、内存峰值、OOM kill 计数、超时状态、Surefire 用例统计和清理状态。资源数据来自容器的 cgroup v2；不可用的指标记录为空，进程以 137 退出也不会被直接误报为 OOM。状态接口只返回经过常见凭证脱敏、去除终端控制码、每路最多 16 KiB 的 stdout/stderr 摘要。

匹配本次测试类的 Surefire XML 报告由 Docker CLI 以受限读取方式写入数据目录的 `sandbox-artifacts/<attemptId>/`。每个报告读取最多 2 MiB + 1 字节，超限时拒绝保存；每次尝试最多 20 个文件且总计不超过 8 MiB。存储层拒绝路径穿越、符号链接存储目录和二进制内容，并在写入前脱敏常见凭证。测试回执与沙箱检查点保存相对产物引用；没有报告时引用列表为空，收集失败时回执包含不含宿主路径的警告码。

每次沙箱尝试另存于数据目录的 `sandbox-executions.sqlite`，关联 Test、Attempt、Sandbox、Run 和 Workspace，并保存获批摘要、镜像与策略版本及状态历史。服务重启先清理遗留容器，再按原测试选择和批准摘要检查工作区：摘要未变时自动创建新 Attempt 重跑；工作区缺失或摘要已变时将回执标为失败并恢复关联任务。测试结果已落库但任务续跑尚未完成时，重启会补做续跑通知。

| 操作 | 接口和请求 |
| --- | --- |
| 查看差异 | `GET /v1/coding-workspaces/<id>` |
| 申请定向测试 | Agent 工具申请，或用 `POST /v1/coding-workspaces/<id>/tests` 提交 `{"module":"shortlink-analytics-api","test":"MetricDimensionsTest"}` |
| 查看申请及结果 | `GET /v1/coding-workspaces/<id>/tests/<testId>` |
| 批准测试 | `POST /v1/coding-workspaces/<id>/tests/<testId>/approve` 提交申请返回的 `{"digest":"<摘要>"}` |
| 提交工作区改动 | `POST /v1/coding-workspaces/<id>/commit` 提交通过的 `testId` 和中文 `message` |

测试申请绑定当前差异。修改后需重新申请。提交需要同一差异上实际通过至少一个指定用例，结果留在工作区的 Git 历史。

## Java 研究偏好

通过 `PUT /v1/preferences/java-research` 保存明确偏好。接口接收四个布尔字段。

```json
{"architectureFirst":true,"traceCalls":true,"conciseCode":true,"interviewSummary":true}
```

`GET` 可查看当前偏好，`DELETE` 可撤销。发送消息时设 `"taskKind":"java-research"`，网关将在本轮开始时读取一次偏好，将计划交给 Pi。普通对话不会加载这份配置。

用 `--repository <目录>` 启动后，可以在 Java 分析的 `sourcePaths` 字段或网页的文件框里指定相对路径。每轮最多读取 8 个仓库内 `.java` 文件，单个上限 32 KiB。所选文件的路径和正文会随本轮消息进入 Pi 会话，并交给配置的模型。请只选择允许发送给该模型的文件。

文件框留空时，Java 研究也可通过 `personal_java_search` 自行查找符号，再通过 `personal_java_read` 读取相关行。工具仅可读取配置仓库内的 `.java` 文件，搜索结果带相对路径和行号。工具返回的源码同样会进入模型和 Pi 会话。轨迹记录工具名称、状态和耗时。

## 配置 Harness Profile

使用 `GET /v1/harness-profiles?kind=project-task&projectId=shortlink-main&taskKind=repo-research` 查看当前配置和版本。通过 `PUT /v1/harness-profiles` 发布新版本。首次设置时 `version` 为 `null`，编辑时填写当前版本。每次提交该作用域的完整配置。合并顺序为 `global`、`user`、`task`、`project`、`project-task`，同一字段采用更具体的值。已显式保存的 Java 偏好优先于合并配置中对应的四项偏好。用 `POST` 向同一端点提交 `scope` 和 `version` 可以回滚，版本为 `null` 时停用该作用域的配置。

```json
{
  "scope": {"kind":"project-task","projectId":"shortlink-main","taskKind":"repo-research"},
  "version": null,
  "config": {
    "context": {"memoryLimit":3,"memoryTokenBudget":2400,"evidenceOrder":["architecture","call-chain"]},
    "planning": {"mode":"adaptive","maxTasks":8,"maxReplans":2},
    "toolRouting": {"allowedTools":["personal_repo_search","personal_repo_read"],"maxCalls":12},
    "workflow": {"execution":"parallel","maxParallel":2},
    "interaction": {"responseDetail":"concise","format":"bullets"}
  }
}
```

`memoryLimit` 设置最多注入的记忆条数，`memoryTokenBudget` 设置记忆内容的 Token 估算预算（默认 3000，范围 0–32000）；预算估算按 CJK 字符约 1 Token、其他字符约 4 字符 1 Token 计算，不等同于具体模型的分词结果。两项设置都会用于正常任务和策略对照评估。

工具名单只能缩小当前任务已授权的范围。并发上限和调用预算由网关执行，回复形式作为模型指令。每轮轨迹包含 Profile 版本、实际提供的工具、调用预算、并发峰值和使用的上下文策略。

## 通用仓库分析

启动时通过一个或多个 `--project-repository "项目ID=本地目录"` 绑定仓库。如已绑定项目，带项目 ID 的请求只读取同名绑定。没有绑定时沿用 `--repository` 作为默认目录。选择 Web 的「通用仓库分析」或请求 `taskKind: "repo-research"`，即可通过 `personal_repo_search` 和 `personal_repo_read` 搜索和读取授权项目的常见源码和 Markdown 文件。支持 Java、Python、TypeScript 等语言。每轮可以附带最多 8 个相对路径，每个文件最多 32 KiB。工具范围仍受 Profile 和仓库路径同时限制。

### 动态规划和子 Agent

为项目或仓库分析任务发布包含以下字段的 Profile。每轮开始时固定该配置。

```json
{
  "planning": {"mode":"adaptive","maxTasks":8,"maxReplans":2},
  "workflow": {"execution":"parallel","maxParallel":2},
  "toolRouting": {"allowedTools":["personal_repo_search","personal_repo_read"],"maxCalls":20}
}
```

规划器生成带依赖的任务图。网关校验任务 ID、依赖与循环，依赖就绪的步骤按并发策略委派给独立 Pi 子进程。子 Agent 没有共享会话，使用同一份受限的只读工具预算，只收到对应任务的数据及已完成的依赖结果。候选发现需要引用本轮附带或经过读取工具确认的源码行。

子任务受阻、发现新证据入口或质量检查发现缺口时，规划器可以保留已有发现并替换剩余步骤。任务总数、重规划次数和规划链路的两分钟时限共同约束执行。质量检查通过后由主会话汇总，耗尽预算时标注部分完成。用 `GET /v1/trajectories/<runId>/replay` 可以查看计划版本、重规划原因、子任务依赖、证据核验结果和质量检查状态。

## 异步事件

`POST /v1/events` 接收 `{"sourceId":"manual-1","sessionId":"<已有会话>","message":"分析"}`，可附带相同的 `taskKind` 和 `sourcePaths`。持久化完成后返回 `202` 和内部事件 ID，从 `GET /v1/events/<id>` 查询进度和结果。重复 `sourceId` 返回首次提交的记录。

本地 Worker 每次认领一条事件。空闲时不调用模型，进程重启后可继续处理排队项或超期认领项。当前投递为至少一次，若进程在 Pi 写入会话之后、事件结果落库之前中止，重试可能再执行一次文本轮次。

`POST /v1/timers` 可提交 `sessionId`、`message` 和 `dueAt`（Unix 毫秒）。省略 `repeatMs` 时仅执行一次，指定周期时恢复后将错过的多次触发合并成一次。`GET /v1/timers/<id>` 的 `lastEventId` 可用于查询最近一轮，`DELETE` 停止尚未入队的后续触发。

对于异步事件和定时任务，可加 `"notify":true`。非空结果和事件完成状态会在一个事务中保存。`GET /v1/notifications` 读取待确认通知，`POST /v1/notifications/<eventId>/acknowledge` 确认已读。默认只保留可查询的事件结果。外部渠道仍待接入。

## 每日 AI / Agent 情报日报

服务每天按北京时间 09:00 通过 Scheduler 触发情报任务；进程重启后会补执行当天尚未入队的日报。Web 页的「立即试跑」按钮或 `POST /v1/daily-intelligence/run` 可手动触发。定时和手动触发共用北京日期作为事件来源 ID，因此同一天只有一条日报任务。Worker 重试会复用 SQLite 中已生成的日报，Outbox 使用同一事件 ID 保证只生成一条通知。

GitHub 板块按创建或推送时间筛选近 7 天的公开 AI、Agent、MCP、记忆和工具编排项目，最多列出 3 个，并尽量附上最新提交说明。B 站板块检索近 14 天发布的视频，按标题、简介和发布时间评分，最多列出最高的 3 条。每项显示 UP 主、时长、链接、总分和评分依据。五项权重为主题相关度 30、技术深度 25、可复现性 20、证据质量 15、时效和实用性 10。初始观看提醒阈值为 80 分，可在 Web 页面调整，或用 `GET/PUT /v1/daily-intelligence/settings` 设置 `{"threshold":85}`。达到阈值且近 30 天未提醒过的 BV 号会显示在日报顶部，并合并进当日 Outbox 通知。

Web 页在「每日 AI / Agent 情报」中提供手动试跑、阈值设置、日报全文和最近 30 天历史。API 可用 `GET /v1/daily-intelligence/reports?limit=30` 读取历史，或 `GET /v1/daily-intelligence/reports/<YYYY-MM-DD>` 读取单日完整报告。GitHub 和 B 站分别检索；其中一方失败、无结果或 B 站需要登录时，报告会在对应板块写明状态，另一板块仍会交付。

首次使用 B 站时，在 Web 页点击「打开 B 站登录窗口」，在弹出的 Chrome 中手动登录，然后点击「检查登录状态」。程序使用数据目录下独立的 `bilibili-profile` 复用授权会话，只读取搜索结果，不点赞、关注、评论或播放视频。需预先安装 Chrome；若未安装到默认位置，可设置 `BILIBILI_CHROME_PATH` 为 Chrome 可执行文件路径。授权配置保存在本机，不会返回 Cookie 内容。登录失效时在同一位置重新登录即可。

## QQ 求职邮件与 Outlook 日历

启动前设置以下环境变量。QQ 邮箱需要先启用 IMAP，并生成邮箱授权码；不要填 QQ 登录密码。`OUTLOOK_CLIENT_ID` 是你在 Microsoft Entra 应用注册中创建的客户端 ID。

```powershell
$env:QQ_MAIL_ADDRESS = "你的QQ邮箱地址"
$env:QQ_MAIL_APP_PASSWORD = "QQ邮箱授权码"
$env:OUTLOOK_CLIENT_ID = "Microsoft应用客户端ID"
# 可选：组织账户使用租户 ID；个人 Microsoft 账户默认使用 common
$env:OUTLOOK_TENANT_ID = "common"
```

Microsoft 应用注册需允许公共客户端设备代码登录，支持你要登录的 Microsoft 账户类型，并添加委派权限 `User.Read`、`Calendars.ReadWrite`。启动邮件功能时，终端会显示一次性登录指引；运行期间复用令牌，重启后需要重新登录。日历写入通过 [Microsoft Graph](https://learn.microsoft.com/graph/api/calendar-post-events)，日程会同步到同一账户的 Outlook for Windows 日历。

QQ 接入使用 `imap.qq.com:993` TLS 和 IMAP IDLE。它不会定时轮询邮箱；只有 IDLE 通知收件箱变化后才取新邮件。若服务器未公布或拒绝 IDLE，程序会发出通知并停止监听，不会改用轮询。断线恢复时会按本地保存的 UID 补取断线期间的新邮件。首次启用只处理之后到达的新邮件，不回溯已有邮件。只监听 INBOX，以只读方式取件，不会更改邮件已读状态。

新邮件正文交给 Pi 当前配置的模型分类和提取，Pi 使用无会话、无工具模式。无关邮件会跳过。待确认的招聘邮件会进入本地通知，例如日期不清楚、存在多个候选时段或置信度不足。只有明确日期而未提供具体时间时创建全天日程，精确时间按北京时间写入。超过 1 MB 的邮件或处理失败也会留下本地通知。

邮件与日历功能需要此进程持续运行。QQ IMAP 服务器实际是否发送 IDLE 新邮件通知、Microsoft 账户授权和日历写入，都需在设置凭据后验证。

只使用手动日历时，设置 `OUTLOOK_CLIENT_ID` 即可，`OUTLOOK_TENANT_ID` 可选。Web 中选「Outlook 日程」并描述明确日期和时段。Agent 先生成包含日历、标题和北京时间的预览，在「查看日历审批」中批准后，由 Worker 写入。等待期间可以继续处理其他任务，审批记录跨网关重启保留，有效期为 24 小时。

API 客户端用 `taskKind: "calendar"` 请求日程，创建预览返回 `202`。可用 `GET /v1/approvals` 查看记录，用 `PUT /v1/approvals/<id>` 提交 `{"decision":"approve"}` 或 `{"decision":"reject"}`。批准只适用于该记录中的标题、时间和目标日历。结果待确认时应先查看 Outlook。

## 轨迹与反馈

同步消息响应包含 `traceId`。`GET /v1/trajectories` 返回最近 100 条执行轨迹，异步运行可通过 `eventId` 关联。记录任务类型、实际读取的偏好快照、请求的源码文件数、耗时和结果状态。提示词和回答由 Pi 会话保存。

每条新轨迹还会保存任务开始时解析出的 Profile 版本引用、合并配置和捕获时间。任务运行期间部署的新版本只会影响后续任务。

通过 `POST /v1/events` 提交启用了自适应规划的只读仓库任务时，干净 Git 工作区支持断点续跑。Worker 重新领取同一事件时复用原 Profile、已验证子任务和剩余依赖图，继续未完成的步骤。恢复时会检查 Git 基线，仓库已更改则以 `adaptive_source_changed` 结束。同步消息仍在本轮完成，异步事件的最终状态通过 `GET /v1/events/<id>` 查看。

所有新任务记录上下文选择理由、模型调用、工具动作、结果与观察摘要、步骤依赖和最终状态。仓库任务在 Git 可用时记录开始前探测到的提交及工作目录是否干净。模型用量来自 Pi 的消息结束事件，按实际收到的 Token 和美元费用记录，并注明费用来源。未知费用为 `null`。异步执行的日程写入可按父运行 ID 关联最初的审批请求。

Repo Coding 将规划、Code/Test/Review 角色动作、测试审批和工具调用保存在同一条事件轨迹中。轨迹检查点随任务状态持久化；重启后未完成的工具动作会标记为 `interrupted`，后续步骤继续追加。相同事件的重试更新原轨迹，不重复生成运行记录。动作和观察不保存提示词、源码、查询、文件路径或工具输出正文，只保留类别、长度、摘要指纹和依赖。

- `GET /v1/trajectories/<runId>/replay` 用保存的工具结果摘要回放步骤，返回执行顺序、依赖和不一致步骤。旧轨迹如无步骤记录会返回 404。
- `PUT /v1/trajectories/<runId>/review` 保存人工质量标注，例如 `{"outcome":"needs_correction","missingEvidence":true,"corrections":2,"reward":0.4}`。奖励是可选的 0 至 1 人工标注。
- `GET /v1/trajectory-dataset?projectId=shortlink-main&taskKind=repo-research&minReward=0.7` 导出通用数据集。提交任务时可附 `caseId`，导出可按 `projectId`、`caseId`、`taskKind`、`outcome`、`profileVersion` 和 `minReward` 筛选，使用 `limit`、`offset` 分页。默认只导出已标注运行，传 `reviewedOnly=false` 可查看待评估样本。
- `GET /v1/trajectory-dataset/java-research` 导出最近 100 条有人工标注的步骤数据及 Profile 版本。导出只保留摘要，不含原始消息、回答、源码、查询文本、文件路径或工具输出。该数据可用于策略分析及回放验证。
- `GET /v1/trajectory-dataset/quality` 统计当前筛选页的样本质量与排除原因。通过门槛的记录具备有效步骤依赖、原 Profile、至少两次可识别的工具调用和人工验收。Repo Coding 还需包含实现、测试选择、带沙箱指标的测试通过和 Review 动作。仓库任务还需固定源码版本，工具观察保留可核对的摘要。加 `reviewedOnly=false` 可检查缺少人工标注的样本。
- `GET /v1/trajectory-dataset/jsonl` 用同一组筛选条件下载通过质量检查的记录，当前数据架构版本为 5。每行包含运行、步骤、工具 Action、Observation、依赖、Profile 版本、检索指标、Context 阶段、Token 估算、预算裁剪与压缩信息、反馈和奖励。Repo Coding 的测试步骤还包含沙箱 Attempt、镜像和策略版本、测试计数、资源指标及清理状态；不导出 stdout、stderr 或报告正文。Context 只导出 Block 类型、优先级、必要性、Token 估算和内容指纹；不导出 Context 正文、来源路径、来源版本或查询文本。项目、用例、角色结果及工具输出用摘要或编号表示。用相同版本的授权源码和原始参数重跑工具后，可核对记录里的观察摘要。

在成功的 Java 分析后，可对 `/v1/trajectories/<traceId>/feedback` 执行 `PUT`。提交一项或多项明确偏好，例如 `{"architectureFirst":true,"conciseCode":false}`，省略的字段不参与统计。`true` 表示希望以后采用这项策略，`false` 表示明确不希望。

## 跨会话长期记忆

长期记忆分为四层：用户画像保存长期偏好，知识记忆保存有来源的项目事实，事件记忆保存已完成任务的重要结果，程序性记忆保存经过验证的执行方法。当前任务进度由 Checkpoint 管理，不应当作长期事件保存；程序性记忆不会由单次成功自动生成。可在 Web 的「长期记忆」面板管理四类记忆。用户画像和程序性记忆可以不填项目 ID，知识和事件记忆需要项目 ID。使用相同项目 ID 的新会话会检索该项目与任务类型的记忆。会话首次填写项目 ID 后会绑定该项目，换项目时请新建会话。每轮最多加入六条相关记忆，只在轨迹里记录记忆编号与版本。编辑或删除会影响后续轮次。

带项目 ID 的 Java 分析、通用仓库研究或 Repo Coding 成功后，服务会在后台用当前 Pi 模型提取最多 3 条记忆候选。模型只收到本轮消息、回答和有限的已读取源码片段。候选保留任务类型及证据引用；知识记忆只接受源码来源，用户画像须来自用户明确陈述，事件记忆只记录本轮已完成的重要结果。打开「长期记忆 → 查看记忆候选」，核对原文和轨迹后保存或拒绝。确认保存的条目才会在相应项目和任务类型中检索。相同项目、任务类型、记忆类型、标题和正文的候选只保留一次。待确认候选会跨重启保留；意外退出后，未完成的提取会在租约过期后重新认领，提取失败最多自动重试三次。当前尚不从无项目 ID 的普通对话提取全局画像。

记忆检索先按项目和任务类型限定作用域，再用 SQLite FTS5 三元字符索引召回标题、正文和来源摘录。全文命中与作用域、标题及记忆类型评分合并，分数相同时按 FTS5 BM25 顺序排列。随后用 MMR 平衡相关性和多样性，相关性权重为 0.5，条目相似度按三元片段的 Jaccard 系数计算。索引随记忆新增、修改和删除同步。默认选择最多 6 条、总计约 3000 Token，在挑选时会跳过放不进剩余预算的条目。可在 Profile 调整这两项上限，普通执行和对照评估共用选择逻辑。

运行时渐进加载记忆：初始上下文只包含所选记忆的 ID、版本、标题和短摘录。若当前索引没有所需主题且 `personal_memory_search` 已开放，Agent 可在本轮检索范围内搜索其他主题；搜索结果仍是短索引，只有调用 `personal_memory_read` 后才会读取完整内容。L0 不开放记忆搜索，L1 仅允许画像记忆，L2 限于当前项目和任务，L3 扩展到当前项目；只有用户明确要求跨项目或历史回溯时才扩大范围。记忆内容不授予工具权限，搜索和读取的轨迹只保留查询指纹、记忆编号及版本。语义向量检索和按整个模型上下文窗口联合分配预算仍是后续工作。

仓库研究、Java 分析和 Repo Coding 的 Profile 可将 `context.retrievalDepth` 设为 `L2` 或 `L3`。`L2` 只检索当前任务类型及全局记忆，`L3` 扩展到同一项目的其他任务类型；用户明确要求回溯历史或跨项目时，显式路由优先。策略进化只有在多条已审阅轨迹反复出现证据缺失、且当前检索未接近 Token 上限时才会提出 `L3` 候选；候选必须在固定源码留出任务上通过质量对照，并经用户批准后才影响后续任务。

策略进化也会观察检索是否反复用满 `memoryLimit`：缺少证据且 Token 仍有余量时可提出增加一条；多次获用户接受且用满上限时可提出减少一条。每次只对当前 Profile 生成候选，仍需在固定源码任务上通过质量对照并经用户批准。

对于 `memoryTokenBudget`，重复出现证据不足且预算接近耗尽时，系统可提出增加 512 Token；多次通过审阅且也反复触及预算上限时，可提出减少 512 Token（预算最低保留 512）。两种方向都要在相同留出任务上验证；只在质量无回退且候选实际减少输入 Token 时，缩减候选才会通过。

如果显式设置了 `context.maxInputTokens`，已接受轨迹也会记录预算使用情况。当至少两次审阅通过的任务都使用了 90% 以上预算时，进化引擎可提出最多缩减 512 Token 的上下文预算；新值仍保留输出预算和安全余量。该候选须在固定留出任务上保持质量并实际减少输入 Token，且经用户批准后才应用。

可在仓库根目录运行 `npm run benchmark:memory --workspace=@pi/personal-agent -- 1000,10000,50000 50`，生成临时 SQLite 记忆库并输出 JSON 基准报告。报告分别测量 L1、L2、L3 配置的检索缓存未命中与命中，包含 P50/P95、命中率、候选数、最终条数、Token 估算、候选查询/FTS/排序各自耗时、检索参数、单并发和运行环境，并标明 L1 50 ms、L2 200 ms、L3 800 ms 的研发 P95 目标是否达到。基准不调用模型；当前语义检索和 Reranker 均关闭。默认数据规模为 1,000、10,000 和 50,000 条，样本数为 50。结果只代表本次硬件、Node.js 和 SQLite 环境，不是跨环境性能承诺。质量评估另用三个合成查询的相关记忆标签计算 Precision@K、Recall@K 和 MRR@K，结果不代表真实任务的回答质量或记忆命中率。

可运行 `npm run benchmark:context --workspace=@pi/personal-agent -- 1 50`，对比固定 Context 与按 Planning、Execution、Testing、Review、Final 阶段构建的 Context，并评估激进、默认、保守三种压缩阈值。报告包括组装 P50/P95、压缩前后及最终 Token 估算、保留和裁剪 Block 数、复用 Block 数、压缩及超预算比例，并记录运行环境。参数依次为合成上下文规模（1～10）、样本数（3～1,000）和可选最大输入 Token 预算（默认 15,000）。此基准不调用模型，`qualityEvaluation` 标为 `labeled_block_relevance`，并报告相关块 Precision/Recall 和无关块数量；该指标只评价块级选择，不衡量块内证据保留率，也不评价生成答案质量或代表真实任务成功率、事实命中率和证据准确率。真实回答质量对照仍需准备固定模型、固定代码版本和人工验收的任务集。

### Agent Task Benchmark（真实仓库校验）

真实仓库任务集采用版本化 JSON，记录两个项目的 Git 提交和源码 SHA-256 指纹。v1 共 100 道提示，两个项目各 50 题；每个项目 Train / Validation / Test 为 30 / 10 / 10。每题必须提供 `taskFamilyId`，同一任务族只能出现在一个数据集拆分中，避免同一目标或近似目标跨 Train、Validation、Test 泄漏。标准事实和源码证据的总数由任务内容决定，不设固定总数。任务覆盖单文件分析、跨模块调用链、架构分析、多步骤问题定位和长程任务恢复。指纹按 Git 跟踪文件的相对路径排序后，对路径和工作区原始字节计算；`.git` 元数据不参与。校验命令只读本地仓库，不会启动 Pi 或调用模型；它会检查任务数量与拆分、任务族拆分、源码是否处于指定干净提交、源码指纹，以及每条黄金证据的路径、行号和原文片段。任务族标识需由数据集作者依据任务目标和证据范围人工归组；相似度报告会辅助发现近似提示和证据重叠，但仍需人工判断。

任务集文件与两个源码目录准备完成后，可在 PowerShell 中运行：

```powershell
$shortlink = "C:\work\shortlink-main"
$aftersale = "C:\work\AfterSaleFlow-Agent-main"
npm run benchmark:tasks:validate --workspace=@pi/personal-agent -- `
  --suite benchmarks/agent-task-repository-suite.v1.json `
  --source "shortlink-main=$shortlink" `
  --source "aftersale-flow-agent=$aftersale"
```

有效结果会输出任务拆分、事实/证据标注数和源码指纹。若源码目录缺失、提交不匹配、工作区有改动、黄金证据指向的文件不是 UTF-8 文本，或证据与源码不一致，命令返回非零状态并列出问题。指纹不匹配时，报告也会显示实际提交和实际指纹，方便审查任务集版本。源码行校验只证明锚点存在，不证明它在语义上支持事实；证据语义复核由质量审计清单单独记录。

对固定数据集运行证据复核门槛和提示相似度分析：

```powershell
npm run benchmark:tasks:quality --workspace=@pi/personal-agent
```

此命令读取版本化数据集和证据复核清单，写出 `benchmarks/agent-task-repository-suite.v1-similarity.json`。完全重复提示和跨拆分任务族会使命令失败；近似提示是需人工查看的告警。Test 拆分只有在该拆分的唯一事实/证据锚点全部核验通过后才能标记为冻结。

v1 数据集已建成于 [`benchmarks/agent-task-repository-suite.v1.json`](benchmarks/agent-task-repository-suite.v1.json)，共 100 道提示、50 组唯一评分规则和 25 个任务族。每个任务族含两个项目各两种提问表述，整个任务族固定在同一拆分中；因此 Test 的 20 道提示来自 5 个任务族，不是 20 个独立任务。每个项目 Train / Validation / Test 为 30 / 10 / 10；五类任务各 20 题。当前共有 246 条事实标注（123 个去重事实定义）和 398 条证据标注（199 个唯一 Fact/Evidence 锚点），数量随任务内容确定。

数据集固定以下源码版本：ShortLink `201fd714a55f04617d5795695690bce906491b04`，SHA-256 `c6ead9c10ff8e2cb95747faea8d8df34201075745d3a5825874a7aba1ecc6bed`；AfterSaleFlow-Agent `73840ea9258010f4c74b4bc049ac8eb755ceaa28`，SHA-256 `d0b75cb4e08a4b50f9d65a2a6166eec2f594884ec94a4885d27ed8c5607a089b`。人工证据核验和相似度分析结果见 [数据集质量报告](benchmarks/agent-task-repository-suite.v1.report.md)、[证据复核清单](benchmarks/agent-task-repository-suite.v1-evidence-review.json) 和 [相似度报告](benchmarks/agent-task-repository-suite.v1-similarity.json)。校验和审计只处理数据集与固定源码，不运行 Agent 或调用模型。

在新的 PowerShell 环境中，可按固定提交准备源码后运行校验：

```powershell
$shortlink = "C:\work\shortlink-main"
$aftersale = "C:\work\AfterSaleFlow-Agent-main"
git clone https://github.com/Jupiter363/shortlink.git $shortlink
git -C $shortlink checkout 201fd714a55f04617d5795695690bce906491b04
git clone https://github.com/Jupiter363/AfterSaleFlow-Agent.git $aftersale
git -C $aftersale checkout 73840ea9258010f4c74b4bc049ac8eb755ceaa28
npm run benchmark:tasks:validate --workspace=@pi/personal-agent -- `
  --suite benchmarks/agent-task-repository-suite.v1.json `
  --source "shortlink-main=$shortlink" `
  --source "aftersale-flow-agent=$aftersale"
```

### Agent Task Benchmark（模拟版）

`npm run benchmark:tasks --workspace=@pi/personal-agent -- <answers.json>` 会按固定版本的任务集评分答案文件并输出 JSON 报告。当前内置 6 个模拟任务，覆盖单文件分析、跨模块调用链、架构分析、多步骤定位、跨会话记忆和断点恢复；训练、验证、测试各 2 题。源码快照和任务均为模拟数据，不来自真实的 shortlink-main 或 AfterSaleFlow-Agent，也不能据此报告 Agent 的实测能力或统计显著性。

答案文件需包含 `suiteId`、`suiteVersion`、`split`、`runId`、`provider`、`model`、`profileVersion` 和 `answers`。`split` 必须为 `train`、`validation` 或 `test`，单个答案文件只能包含该拆分中的题目。`answers` 中每项包含 `caseId`、`answer`，以及可选的 `humanScores`（`reasoningQuality` 和 `instructionFollowing` 均为 0～100）。遗漏的题目会标记为 `not_run`；人工评分未提供时保留自动指标，但不计算总分和任务成功率。基准事实可配置多个 `acceptedPhrases`，匹配其中任一短语即可命中；引用仍需与匹配事实出现在同一行，并指向固定快照中的有效证据。`evidenceAccuracy` 是事实证据覆盖率与引用精确率的平均值；报告也分别列出这两项。`objectiveScore` 将自动权重归一化到 100 分：`(35×factAccuracy + 25×evidenceAccuracy + 20×taskCoverage) / 80`；达到题目阈值且没有伪造引用时计为 objective success。`objectiveSuccessRate` 和 `meanObjectiveScore` 不依赖人工评分；`taskSuccessRate` 和 `meanTaskScore` 只统计完成人工复核的题目。报告按项目、任务类别和难度分组。引用格式为 `[相对路径:行号]`，伪造路径或行号会让该题无法通过成功门槛。`benchmark:tasks` 只离线评估已提供的答案，不会调用模型。

要让 Pi 实际执行一个拆分，可运行：

```powershell
$piEntry = "C:\path\to\pi"
$provider = "your-provider-id"
$model = "your-model-id"
npm run benchmark:tasks:run --workspace=@pi/personal-agent -- `
  --pi-entry $piEntry --provider $provider --model $model `
  --split train --output .artifacts/evaluations/train.json --repetitions 1
```

将前三个变量替换成 Pi 可执行入口路径，以及当前 Pi 配置中使用的 provider 和 model ID。

该命令通过 Pi 的无会话执行器逐题运行，给仓库题开放模拟快照上的只读搜索和读取工具，给跨会话记忆题开放模拟记忆搜索和读取工具。每次重复使用独立临时会话和相同基线提示，不加载已部署 Profile。生成参数沿用 Pi provider 当前配置，报告将此标为 `pi_provider_defaults`；对照运行应保持 Pi 配置不变。输出文件包含模型回答、Token/费用、延迟、工具调用统计和自动评分；人工推理质量、指令遵循仍待复核。执行层汇总另外按项目、任务类别和难度统计完成数、耗时、Token、费用及工具调用。输出路径已存在时命令会失败，不覆盖旧报告。运行需要 Pi 已配置对应 provider 的凭据；执行会调用所选模型并可能产生费用。

真实任务集可传入同一个 Runner；命令会先做无模型校验，校验通过后才调用所选模型：

```powershell
npm run benchmark:tasks:run --workspace=@pi/personal-agent -- `
  --pi-entry $piEntry --provider $provider --model $model `
  --suite benchmarks/agent-task-repository-suite.v1.json `
  --source "shortlink-main=$shortlink" `
  --source "aftersale-flow-agent=$aftersale" `
  --split validation --output .artifacts/evaluations/repository-validation.json --repetitions 1
```

离线复评也支持同一真实套件：

```powershell
npm run benchmark:tasks --workspace=@pi/personal-agent -- `
  --suite benchmarks/agent-task-repository-suite.v1.json `
  --source "shortlink-main=$shortlink" `
  --source "aftersale-flow-agent=$aftersale" `
  .artifacts/evaluations/repository-validation-reviewed.json
```

模拟版仍不代表真实仓库评测。真实仓库任务集已通过源码快照和证据校验，但本阶段没有运行 Agent 性能评测，因此不能据此报告真实仓库能力分数。

答案文件格式示例（仅说明字段，不代表评测结果）：

```json
{
  "suiteId": "agent-task-simulated",
  "suiteVersion": "1.1.0",
  "split": "test",
  "runId": "manual-run-001",
  "provider": "manual",
  "model": "human-reviewed",
  "profileVersion": null,
  "answers": [
    {
      "caseId": "sim-005-cross-session-memory",
      "answer": "项目 simulated-shortlink-main 的创建链路是 LinkController、LinkService、LinkMapper [docs/project-memory.md:2]。创建事件使用 link-created Topic [docs/project-memory.md:3]。",
      "humanScores": {"reasoningQuality": 90, "instructionFollowing": 100}
    }
  ]
}
```

升级四层分类时，旧偏好映射为用户画像，旧项目事实映射为知识记忆，旧任务进度和交付结果映射为事件记忆；程序性记忆需后续经验证后创建。旧任务进度的迁移数据是历史兼容项，之后不再自动提取新的任务进度记忆。

API 使用 `GET /v1/memories` 查看，`POST /v1/memories` 新建，`PUT /v1/memories/<id>` 带当前 `version` 更新，`DELETE /v1/memories/<id>` 删除。用 `GET /v1/memory-candidates` 查看待确认候选，用 `PUT /v1/memory-candidates/<id>` 提交 `{"decision":"approve"}` 或 `{"decision":"reject"}`。

记忆列表同时显示每个当前版本被检索的次数，以及相关轨迹的评审、接受、纠正和缺少证据次数。`GET /v1/memory-usage?limit=100` 可查询最多 1,000 个记忆版本的聚合数据；统计按记忆 ID 与版本分组，不保存额外的查询正文。

每条记忆的新增和修改都会保存版本快照及原因。编辑接口可附带 `reason`，省略时记录为“用户编辑”；`GET /v1/memories/<id>/revisions` 按版本顺序查看历史。旧数据会以当前内容建立迁移基线，无法还原迁移前未保存的版本。删除记忆时同时删除其修订历史。

记忆还保留来源类型、来源引用、原文摘录和仓库 Git 版本。自动提取只把可核验的源码引用及干净仓库的提交 SHA 写入候选，用户批准后这些字段随记忆和后续修订一起保存；已有记忆的原文摘录无法从旧数据还原。

## Java 策略进化

`POST /v1/evolution/java-research` 读取最近 30 条带明确反馈的成功 Java 运行。较早的 20 条生成候选，最近的 10 条只做验证。每项学习须至少有 5 条训练标签且达到 75% 共识。每项候选变更须有至少 3 条留出标签，匹配率至少 70%，并高于现行策略。验证通过的候选进入待审批状态，不会自动影响任务。

`GET /v1/evolution/java-research` 可查看当前部署版本、候选状态以及训练和验证轨迹编号。对通过验证的候选执行 `PUT /v1/evolution/java-research/candidates/<version>/approve` 后才会部署。`PUT /v1/evolution/java-research/active` 可回滚到以前已批准的 `{"version":1}`，或用 `{"version":null}` 停用。已开始的任务继续使用原快照。

Java 研究偏好候选保存在任务级 Profile，调整 Planning 和 Interaction 中的四个偏好字段。已保存的明确偏好会覆盖对应字段，任务提示中以用户本轮的明确要求优先。

### Java 上下文策略对照

启动时传入 `--repository`。先给同项目至少 3 个不同的已完成任务加质量标注，至少 2 个且至少半数标为缺少证据。满足条件时可以生成一个「优先有来源的项目事实并结合正文匹配排序」的候选。用未参与标注的独立任务做留出评估，避免换个说法重用训练题。

`POST /v1/evolution/java-context` 接受 `projectId`、完整 Git 提交哈希 `revision`、Pi 中配置的 `provider` 与 `model`、以及 3 至 30 条 `tasks`。一次实验只允许一个项目和一个固定 revision；shortlink-main 与 AfterSaleFlow-Agent 的 15 题需要分别提交。题目应覆盖不同真实任务，其中一条任务的结构如下，路径、行号和源码片段要替换成固定提交中的实际值。

```json
{
  "id": "cache-ttl",
  "message": "核对默认缓存过期时间",
  "sources": ["src/CacheConfig.java"],
  "expected": [{
    "answerText": "默认 60 秒",
    "path": "src/CacheConfig.java",
    "line": 12,
    "sourceText": "int ttlSeconds = 60;"
  }]
}
```

每题用无历史会话、同一实际模型、相同固定版本的源码和零工具预算比较基础上下文、当前记忆检索、候选上下文三组。请求可设置 `repetitions` 为 1 至 5，省略时为 1；三组的执行顺序会按任务和轮次轮换，报告保留每题每轮的结果。总模型调用数为任务数 × 3 组 × 重复次数。候选必须在所有配对轮次中均不低于当前记忆组，并至少有一轮改善。报告保存事实和引用命中数、未匹配的引用数、耗时、Token 和费用。这里的质量由人工编写的答案短语和源码行判定。用户纠正次数来自线上人工标注。

- `GET /v1/evolution/java-context?projectId=shortlink` 查看该项目已启用的版本、候选和对照报告。
- `PUT /v1/evolution/java-context/active` 提交 `{"projectId":"shortlink","decision":"approve","version":1}`。验证通过且基线仍有效时，激活该项目级 Profile。项目级记忆排序会作为同一项目后续任务的配置，并可由 `project-task` 作用域覆盖。
- 同一接口提交 `{"projectId":"shortlink","decision":"rollback","version":null}` 停用。可将 `null` 换成以前批准的版本号。

## 通用仓库策略进化

给同项目至少三个不同的 `repo-research` 运行添加质量标注。系统基于证据缺失、用户纠正、读取失败和任务图中独立步骤的出现频次，分别提出 Context、Planning、Tool Routing 与 Workflow 配置。若多数缺证据轨迹中，至少半数检索到的记忆 Token 已达到当前预算的 90%，候选会把记忆 Token 预算上调 512（最高 32,000）。这只生成待验证的 Profile 候选，仍须通过留出任务对照并由用户批准。没有稳定信号时，继续使用当前配置。

`POST /v1/evolution/repo-policy` 使用上方对照实验的请求结构，源码也可来自 TypeScript、Python 等支持的类型。3 至 30 个留出任务必须与历史训练任务的 ID 和消息指纹互异。两组交替运行，使用同一实际模型、固定 Git 源码和相同的只读工具实现。评估按各组 Profile 应用 Context Token 预算和规则压缩。报告记录逐题事实与引用命中、工具调用、并发峰值、模型 Token 与费用、输入和选中 Context Token 估算、被裁剪 Block 数、压缩等级和耗时。候选须逐题不低于基线；质量提升、全部答对时减少工具调用，或全部答对且选中 Context Token 估算下降，才可通过。

`GET /v1/evolution/repo-policy?projectId=shortlink` 查看候选与对照结果。用 `PUT /v1/evolution/repo-policy/active` 提交 `{"projectId":"shortlink","decision":"approve","version":1}` 部署，`{"projectId":"shortlink","decision":"rollback","version":null}` 停用。候选仅应用于该项目的新 `repo-research` 运行。

策略实验也可通过 `POST /v1/evolution/task-policy` 显式指定 `taskKind`，目前支持 `java-research` 与 `repo-research`；查询使用 `GET /v1/evolution/task-policy?projectId=shortlink&taskKind=repo-research`，批准或回滚使用 `PUT /v1/evolution/task-policy/active`，请求中同样带 `taskKind`。两类研究策略按任务类型分别训练、留出验证和部署，实验任务必须使用固定源码版本并与训练任务不同。项目任务 Profile 可按任意已支持的任务类型分别保存和自动选择，包括 `repo-coding`；但自动策略学习与对照评估目前只覆盖 Java 研究和通用仓库研究，编码任务仍需先建设包含测试结果的固定基准集，不能仅凭轨迹频次自动部署策略。

## 验证

```powershell
node --test --test-concurrency=1 apps/personal-agent/test/*.test.ts
```

测试使用模拟 Pi 子进程或测试适配器，覆盖会话续接、事件恢复、日报去重、记忆召回、编码审批续跑和轨迹导出，无需模型凭证。真实模型对照及 B 站、QQ 邮箱和 Outlook 联调需要另外配置。
