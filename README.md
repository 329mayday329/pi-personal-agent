# Pi Adaptive Personal Agent

基于 Pi 的本地个人 Agent。你可以分析仓库、在独立工作区修改 Java 代码，也可以让它定时生成 AI / Agent 日报，将 QQ 邮箱里的求职安排同步到 Outlook。跨会话长期记忆和版本化 Harness Profile 让后续任务复用已确认的知识、偏好和执行策略。

应用由 Node.js 和 TypeScript 实现，主要代码在 [`apps/personal-agent`](apps/personal-agent/)。Java 是仓库分析和受控代码编辑的任务场景。项目复用 Pi CLI 执行模型调用和工具循环，在本地用 SQLite 保存任务状态，Pi 会话另存为文件。

## 快速开始

需要 Node.js 24 或更新版本、已配置模型的 Pi CLI，以及本仓库的依赖。以下命令从仓库根目录执行，以 PowerShell 为例。

```powershell
npm ci --ignore-scripts
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
```

已安装 Pi 时可跳过全局安装。若尚未配置模型，先运行 `pi`，在 Pi 中用 `/login` 配置支持的提供方，或按所用提供方配置 API 密钥。退出 Pi 后启动网关。

```powershell
$env:PERSONAL_AGENT_TOKEN = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$piRoot = Join-Path (npm root -g) '@earendil-works/pi-coding-agent'
$piPackage = Get-Content -Raw (Join-Path $piRoot 'package.json') | ConvertFrom-Json
$piEntry = Join-Path $piRoot $piPackage.bin.pi
node apps/personal-agent/src/main.ts --pi-entry $piEntry
```

打开 [本地 Web 页面](http://127.0.0.1:8795/)，填入当前终端的 `PERSONAL_AGENT_TOKEN`，发送一条普通对话。首次留空会话 ID，之后可用返回的 ID 继续。API 客户端用 `Authorization: Bearer <令牌>` 调用。重启时使用同一数据目录和启动工作目录即可续接。

网关启动后，可在 PowerShell 运行以下命令进入终端多轮对话（将路径替换为项目目录，可从任意目录执行）。默认进入当前项目的只读仓库研究模式；期间连续输入消息会复用同一会话，输入 `/exit` 结束。通过 `/mode chat` 切回无工作工具的普通对话。

```powershell
npm --prefix "C:\path\to\pi-personal-agent" run personal-agent:chat
```

要分析本地仓库，启动网关时增加 `--project-repository 'shortlink-main=C:\path\shortlink-main'`，替换为你自己的本地目录。在 Web 选择「通用仓库分析」，填写项目 ID `shortlink-main`，例如问「短链接创建从入口到写库经过哪些方法？请给出源码路径和行号。」同一会话首次使用项目 ID 后会绑定该项目。

## 当前功能

| 能力 | 当前可用的流程 |
| --- | --- |
| 会话、事件和定时 | Web、终端或 HTTP API 对话并续接会话。终端按模式开放普通对话、只读仓库研究、Java 研究或日历审批。用 API 提交异步事件、一次性或周期任务，查询结果并确认本地通知。服务重启后可继续处理队列。 |
| Java 和通用仓库分析 | 在授权目录内搜索、读取源码与 Markdown。Java 研究支持先分析架构、追踪真实调用链、精简代码片段和生成面试总结。启用自适应规划后，子 Agent 按任务依赖执行，发现阻塞或证据缺口时调整后续步骤。干净 Git 仓库的异步研究任务支持断点恢复。 |
| Repo Coding | 通过异步 API 提交，在独立 Git 工作区内由 Code、Test 和 Review 角色协作。测试审批绑定差异摘要，定向 Maven 测试在隔离 Docker 容器中执行。回执保存镜像、策略、代码摘要、耗时、测试统计和经过脱敏限长的输出。测试后继续执行并按结果调整计划；通过后可用 API 在工作区创建本地提交。编辑范围是 Java 主源码和测试源码。 |
| 每日 AI / Agent 情报 | 北京时间 09:00 定时运行，也可在 Web 手动触发。GitHub 和 B 站分别最多列出三条。B 站根据视频标题、简介等信息评分，达标项加入当天观看提醒。日报与本地通知按日期去重。 |
| 求职邮件与日历 | QQ 邮箱以 IMAP IDLE 接收新邮件通知，Pi 分类并提取面试、笔试或测评时间。明确安排写入 Outlook，需核对的邮件进入本地通知。手动创建 Outlook 日程要先批准预览。 |
| 轨迹与反馈 | 查询 Profile 版本、任务图、动作、观察摘要、用量和质量标注。支持摘要回放和筛选数据，将通过质量门槛的运行导出为 JSONL。 |

B 站需要时可从 Web 打开独立 Chrome 会话手动登录。QQ 邮箱与 Outlook 需要单独配置授权，定时与邮件监听依赖网关持续运行。配置、请求示例和输出见 [应用使用手册](apps/personal-agent/README.md)。

## 五层架构

| 层 | 本仓库当前实现 |
| --- | --- |
| 1. 交互接入 | 本地 Web UI 和带 Bearer 令牌的 HTTP API。Web 支持对话、源码分析、日报、长期记忆和日历审批。编码工作流、轨迹导出与进化从 API 操作。 |
| 2. Always-on Infrastructure | Gateway 接收请求，Session Manager 接续会话。Scheduler 将到期任务写入 Event Inbox，Worker 执行并把通知写入 Outbox。日历与定向测试记录各自的审批状态。 |
| 3. Adaptive Harness | Memory Engine 管理长期记忆，Context Engine 组织指令与记忆，Planning Engine 和 Workflow Manager 组织任务。Tool Router 限定可用工具，Evaluator 和 Evolution Engine 用反馈与对照结果评估候选策略。 |
| 4. Pi Agent Runtime | 网关通过 Pi CLI 子进程及工具桥接复用 Pi 的 Agent 循环与模型接口。主会话持久化，子任务和模型对照用独立的临时会话。 |
| 5. 执行环境与数据 | SQLite 保存事件、审批、记忆、策略和轨迹。Pi 会话与编码工作区保存在本地文件系统。已接入授权仓库只读工具、Java Patch、Docker Maven 测试沙箱、B 站 Chrome 搜索和 Outlook。 |

```mermaid
flowchart LR
    UI["Web / HTTP API"] --> Gateway
    Gateway -->|同步消息| Harness["Adaptive Harness"]
    Gateway -->|异步任务| Inbox["Event Inbox"]
    Scheduler --> Inbox
    Inbox --> Worker
    Worker -->|消息任务| Harness
    Worker -->|日报| Feeds["GitHub / B 站"]
    Harness --> Pi["Pi CLI + 授权工具"]
    Pi -->|同步答复| Gateway
    Pi -->|异步结果| Worker
    Worker -->|保存通知| Outbox
    Harness --> Trace["Trajectory Store"]
    Trace --> Evolution["Evolution Engine"]
    Evolution -->|评估通过并批准| Profile["新版 Profile"]
    Profile -->|后续任务| Harness
```

默认数据目录是 `.artifacts/personal-agent/`，可用 `--data-dir` 指定。会话正文落在 `pi-sessions/`，编码任务的差异和本地提交留在 `coding-workspaces/`。

## 记忆与上下文

Memory Engine 将长期数据分成用户画像、知识、事件和程序性记忆。仓库任务结束后，模型可从明确偏好、已读源码、已完成结果中提取候选。用户在 Web 核对来源后确认保存。来源引用、摘录和修订历史可用于追查记忆如何形成，任务进行中的状态由检查点管理。

每轮开始时，Memory Engine 按项目和任务类型筛选记忆，用 SQLite 全文检索召回，再结合相关性和多样性选取条目。比如分析缓存问题时，可以同时选入缓存过期策略和失效链路，避免相似条目占满预算。Context Engine 将选中的记忆和任务指令组成这轮上下文。Profile 可调记忆条数和估算 Token 预算，默认最多 6 条、3000 Token。

Harness Profile 是一组版本化配置。它按全局、用户、任务、项目、项目与任务组合的顺序合并，具体作用域优先。配置用于证据组织、规划上限、工具名单与调用预算、研究任务并发和回复结构。任务运行时记录实际使用的 Profile，方便解释行为变化。

## Harness Evolution

现有进化通过 API 触发，总体流程是「采集轨迹 → 读取人工反馈 → 生成候选 → 留出评估 → 用户批准后部署」。留出任务是未用于生成策略的独立样本。批准或回滚影响后续任务。

| 路径 | 实际做法 |
| --- | --- |
| Java 偏好 | 最近 30 条带反馈的成功运行中，较早 20 条用于统计四项偏好，最近 10 条核对候选是否比当前版本更匹配用户。 |
| Java 上下文 | 当同项目多次标注缺少证据时，提出优先检索有来源记忆的候选。用固定模型、Git 版本和零工具预算，对比基础上下文、当前记忆和候选策略。 |
| 仓库研究策略 | 从 Java 或通用仓库研究分别学习。规则结合证据缺失、用户纠正、读取失败和可并行步骤提出候选，用固定源码的独立任务比较回答和工具指标。 |

对照报告记录事实与引用命中、Token、费用和耗时，仓库策略报告还记录工具调用。当前仓库提供评估流程和模拟用例，实际效果需要用本地仓库、人工标注和真实模型跑对照。步骤与接口见 [应用手册的策略进化部分](apps/personal-agent/README.md#java-策略进化)。

## 软件包

| 目录 | 用途 |
| --- | --- |
| [`apps/personal-agent`](apps/personal-agent/) | 个人 Agent 应用、网关、Web 页面和应用测试。 |
| [`packages/coding-agent`](packages/coding-agent/) | Pi CLI、会话存储与扩展接口。应用通过 CLI 调用其运行时。 |
| [`packages/agent`](packages/agent/) 与 [`packages/ai`](packages/ai/) | Pi 的 Agent 循环、工具调用及多提供方模型接口。 |
| [`packages/tui`](packages/tui/)、[`packages/durable`](packages/durable/) 与 [`packages/chord`](packages/chord/) | 此单体仓库中的其他 Pi 基础设施，各目录有独立说明。 |

## 权限与容器化

网关只监听本机回环地址，采用单用户、单进程模式。普通对话禁用工具，仓库研究在绑定的目录内只读，Repo Coding 的 Patch 作用于独立工作区。获批 Maven 测试使用独立快照，在无网络、受资源限制的 Docker 容器中执行；容器不挂载宿主机目录，进程退出或服务重启后清理容器和临时快照。源码、选中的长期记忆和待分类邮件正文可能发送给配置的模型，数据目录也包含本地会话记录。

直接运行上游 Pi CLI 时，工具权限与网关不同。有关 Pi CLI 在 Docker、Gondolin 和 OpenShell 下的运行说明，见 [上游容器化文档](packages/coding-agent/docs/containerization.md)。

## 参与贡献

先阅读 [AGENTS.md](AGENTS.md) 中的开发和 Git 规则，以及 [CONTRIBUTING.md](CONTRIBUTING.md) 中的上游贡献流程。

## 开发

在仓库根目录执行。

```powershell
npm ci --ignore-scripts
npm run check
node --test --test-concurrency=1 apps/personal-agent/test/*.test.ts
```

应用测试使用模拟 Pi 子进程或测试适配器。验证真实 B 站、QQ 邮箱和 Outlook 接入需要本地安装、网络和授权。需要从本仓库源码构建 Pi CLI 时，使用 `npm run build`，再将 `--pi-entry` 指向 `packages/coding-agent/dist/bundle/cli.js`。已准备模型数据时也可用 `npm run build:offline`。

### 使用 Nix 运行 Pi CLI

在支持 Nix 的系统中，可用 `nix run .` 从当前源码启动 Pi CLI。要运行个人 Agent，仍需按快速开始启动应用网关。构建定义见 [flake.nix](flake.nix)。

### 软件供应链与发布工具

依赖以 [package-lock.json](package-lock.json) 为准，安装时使用 `--ignore-scripts`。`npm run check` 包含版本锁定和依赖声明检查。上游的本地包打包和独立二进制构建入口见 [打包脚本](scripts/pack-packages.mjs)与[二进制构建脚本](scripts/build-binaries.sh)。

## 路线图

后续重点包括记忆冲突与过期治理、语义向量检索、整个模型上下文窗口的预算管理，以及真实仓库对照实验。Desktop、Telegram、PostgreSQL、Redis、通用 Terminal / MCP 工具和编码任务策略自动学习也属于后续范围。五层目标及阶段验收见 [设计路线图](apps/personal-agent/ROADMAP.md#阶段和验收)。

## 许可证

[MIT](LICENSE)。本仓库基于 Pi，保留上游的软件包及许可声明。
