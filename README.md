<p align="center">
  <a href="https://pi.dev">
    <img alt="Pi 标志" src="https://pi.dev/logo-auto.svg" width="128">
  </a>
</p>
<p align="center">
  <a href="https://discord.com/invite/3cU7Bz4UPx"><img alt="Discord" src="https://img.shields.io/badge/discord-community-5865F2?style=flat-square&logo=discord&logoColor=white" /></a>
  <a href="https://www.npmjs.com/package/@earendil-works/pi-coding-agent"><img alt="npm" src="https://img.shields.io/npm/v/@earendil-works/pi-coding-agent?style=flat-square" /></a>
</p>

> 新贡献者提交的议题和 PR 默认会自动关闭。维护者每天会审查这些被自动关闭的议题。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

# Pi

Pi 是一个精简、可扩展的代理框架，可以按自己的需要定制。

让 Pi 适应你的工作流程。你可以用[扩展](packages/coding-agent/docs/extensions.md)、[技能](packages/coding-agent/docs/skills.md)、[提示词模板](packages/coding-agent/docs/prompt-templates.md)和[主题](packages/coding-agent/docs/themes.md)来定制 Pi，再将它们打包成 [Pi 软件包](packages/coding-agent/docs/packages.md)，通过 npm 或 Git 分享。

Pi 提供功能完善的默认配置。子代理和计划模式等功能可按需添加。你可以让 Pi 帮你实现所需功能，也可以安装符合你工作方式的软件包。

你可以[交互式使用 Pi](packages/coding-agent/docs/usage.md)，通过[打印或 JSON 模式](packages/coding-agent/docs/cli.md)实现自动化，通过 [RPC](packages/coding-agent/docs/rpc.md) 控制 Pi，或使用 [Pi TypeScript SDK](packages/coding-agent/docs/sdk.md) 构建应用。[OpenClaw](https://github.com/OpenClaw/OpenClaw) 是一个实际集成案例。

[Pi Adaptive Personal Agent](apps/personal-agent/README.md) 是本仓库的个人代理应用，提供本地 Web 会话、持久化事件与定时、Java 分析偏好和可回滚的策略进化。实现状态与验收标准见[路线图](apps/personal-agent/ROADMAP.md)。

## 快速开始

安装命令行工具：

```bash
curl -fsSL https://pi.dev/install.sh | sh
```

在 Windows 上：

```shell
powershell -c "irm https://pi.dev/install.ps1 | iex"
```

安装器会锁定所有依赖的版本。更新 Pi 时运行 `pi update`。你也可以直接用 npm 安装，此方式不会锁定传递依赖的版本。

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
```

Pi 需要 Node.js 22.19 或更高版本。macOS、Linux 和 Windows 的安装器可在需要时安装 Node.js。正常通过 npm 安装 Pi 时，无须运行依赖的生命周期脚本。

进入你希望 Pi 工作的目录，再启动 Pi。

```bash
cd /path/to/project
pi
```

要使用内置支持的 AI 提供方，在 Pi 中运行 `/login` 以关联订阅或配置 API 密钥，然后给 Pi 一个任务。

完整的配置和使用说明见[文档](https://pi.dev/docs/latest)，演示见 [pi.dev](https://pi.dev)。

## 使用 Nix 运行

```bash
nix run github:earendil-works/pi/stable
```

`stable` 指向最新发布版。使用 `nix profile add github:earendil-works/pi/stable` 安装，使用 `nix profile upgrade pi` 更新。要锁定版本，请使用 `github:earendil-works/pi/v1.0.0` 之类的发布标签。要使用 `main` 上尚未发布的改动，请使用 `github:earendil-works/pi`。Nix 会从源码构建 Pi。

Nix 构建支持 Linux 和 macOS 上的 ARM64 和 x86-64 架构。在本地检出的源码目录中，运行 `nix build .` 即可构建，运行 `nix run .` 即可启动。

Nix 采用离线构建，因此随构建产物提供的模型数据来自 `nix/model-catalog.json` 锁定的 pi.dev 模型目录修订版本。运行时，Pi 照常从 pi.dev 读取更新的目录数据并覆盖随附版本。锁定的版本与检出的源码不再匹配时，例如新增提供方或现有提供方支持了新的模型类型，Nix 工作流会更新 `main` 上的锁定版本。手动更新可运行：

```bash
npm run update:model-catalog-pin
```

## 软件包

这个单体仓库包含 Pi CLI 及其配套库。

| 软件包 | 说明 |
|---------|-------------|
| **[@earendil-works/chord](packages/chord)** | 面向跨进程应用的对象运行时，提供契约、文档、存储、链接、支持热重载的插件、HTTP、worker 以及 Web 和终端客户端 |
| **[@earendil-works/pi-telemetry](packages/telemetry)** | 与供应商无关的遥测契约、参考适配器、一致性测试和带类型的 schema |
| **[@earendil-works/pi-ai](packages/ai)** | 统一的多提供方大语言模型 API，支持 OpenAI、Anthropic、Google 等提供方 |
| **[@earendil-works/pi-durable](packages/durable)** | 支持持久化会话、任务和文档的运行时 |
| **[@earendil-works/pi-agent-core](packages/agent)** | 支持工具调用和状态管理的代理运行时 |
| **[@earendil-works/pi-coding-agent](packages/coding-agent)** | 交互式编程代理 CLI |
| **[@earendil-works/pi-tui](packages/tui)** | 支持差量渲染的终端界面库 |

关于 Slack 和其他聊天工具的自动化与工作流，参见 [earendil-works/pi-chat](https://github.com/earendil-works/pi-chat)。

## 权限与容器化

Pi 没有内置权限系统来限制对文件系统、进程、网络或凭据的访问。默认情况下，Pi 以启动它的用户和进程所拥有的权限运行。

如需更强的隔离，可以在容器或沙箱中运行 Pi。[容器化文档](packages/coding-agent/docs/containerization.md)介绍了三种方式：

- **Gondolin 扩展**。在宿主机保留 `pi` 和提供方认证，将内置工具和 `!` 命令交给本地 Linux 微型虚拟机运行。
- **Docker**。在本地容器中运行整个 `pi` 进程，提供基本隔离。
- **OpenShell**。在由策略控制的沙箱中运行整个 `pi` 进程。

## 参与贡献

贡献指南见 [CONTRIBUTING.md](CONTRIBUTING.md)。适用于人与代理的项目规则见 [AGENTS.md](AGENTS.md)。Pi 的长期计划见 [RFC](https://rfc.earendil.com/keyword/pi)。

## 开发

```bash
npm install --ignore-scripts  # 安装所有依赖，跳过生命周期脚本
npm run build         # 刷新模型数据，再构建所有包
npm run build:offline # 使用现有模型数据重新构建，无须联网
npm run check         # 检查代码规范、格式和类型
./test.sh            # 运行测试，缺少 API 密钥时跳过依赖大语言模型的测试
./pi-test.sh         # 从源码运行 pi，可从任意目录执行
```

### 在单体仓库外使用本地包

将所有公开发布的包打包为同一组本地产物。

```bash
npm run pack:packages -- --out .artifacts/pi-packages
```

此命令会在构建 `pi-ai` 之前刷新模型数据。如果模型数据已准备好，可传入 `--offline-model-data`，以免访问网络。

接着配置外部项目，使其使用所需的软件包，并从同一组产物中解析所有 Pi 依赖。默认使用 npm。

```bash
node scripts/use-local-packages.mjs \
  --manifest .artifacts/pi-packages/manifest.json \
  --consumer ../my-project \
  --package @earendil-works/pi-durable \
  --package @earendil-works/pi-agent-core
cd ../my-project
npm install --ignore-scripts
```

如果外部项目使用 pnpm，请将 `--consumer` 指向该项目的工作区根目录。

```bash
node scripts/use-local-packages.mjs \
  --manifest .artifacts/pi-packages/manifest.json \
  --consumer ../my-project \
  --package @earendil-works/pi-agent-core \
  --package-manager pnpm
cd ../my-project
pnpm install --ignore-scripts
```

每个直接依赖都要传入一次 `--package`。该命令会更新外部项目的 `package.json`，写入由内容寻址的本地 `file:` 引用。传递依赖的覆盖配置会写入 `package.json`（npm）或 `pnpm-workspace.yaml`（pnpm）。安装或更新外部项目期间，需保留产物目录供项目访问。修改 Pi 源码后，重新运行打包与配置这两条命令。

## 从发布源码构建独立二进制程序

GitHub 发布版包含带版本号的源码归档，其校验值记录于该发布版的 `SHA256SUMS` 文件中。解压后，运行构建官方独立二进制程序所用的脚本。

```bash
VERSION="<release-version>"
tar -xzf "pi-${VERSION}-source.tar.gz"
cd "pi-${VERSION}"
./scripts/build-binaries.sh --offline-model-data --platform linux-x64 --out "$PWD/out"
```

归档包含发布版的模型数据和预编译的原生组件。`--offline-model-data` 会使用归档里的模型数据，跳过提供方目录刷新。脚本会安装依赖并构建可执行文件及其运行时资源。如果依赖已准备好，可以传入 `--skip-install`。

## 软件供应链安全

npm 依赖变更按代码变更审查。

- 外部直接依赖锁定到确切版本。内部工作区包继续使用版本范围。
- `.npmrc` 设置 `save-exact=true` 和 `min-release-age=2`，避免 npm 解析依赖时选用当天发布的版本。
- 依赖以 `package-lock.json` 为准。除非设置 `PI_ALLOW_LOCKFILE_CHANGE=1`，否则提交前钩子会拦截锁文件提交，防止误提交。
- `npm run check` 验证直接依赖是否锁定、导入是否兼容原生 TypeScript，以及生成的 coding-agent 安装锁文件是否正确。
- pi.dev 安装器使用从根锁文件生成的 `packages/coding-agent/install-lock/` 进行安装，以锁定传递依赖的版本。npm 包不锁定传递依赖。
- 本地对发布产物的冒烟测试和 npm 发布使用同一个 tarball 打包工具。npm 直接发布已经验证的 tarball，无须重新打包工作区目录。
- 本地安装发布版、按文档通过 npm 安装，以及运行 `pi update --self` 时，只要支持，就使用 `--ignore-scripts`。
- CI 用 `npm ci --ignore-scripts` 安装依赖。定时运行的 GitHub 工作流执行 `npm audit --omit=dev` 和 `npm audit signatures --omit=dev`。
- 生成安装锁文件时，会用明确的允许列表控制依赖的生命周期脚本。带有生命周期脚本的新依赖必须先通过审查，才能通过检查。

## 分享你的开源编程代理会话

如果你用 Pi 或其他编程代理参与开源项目，欢迎分享会话。

公开的开源项目会话记录包含实际任务、工具使用、失败与修复过程，可以弥补简化基准测试的局限，帮助改进编程代理。

完整说明见[这篇 X 帖子](https://x.com/badlogicgames/status/2037811643774652911)。

发布会话可使用 [`badlogic/pi-share-hf`](https://github.com/badlogic/pi-share-hf)，配置说明见该项目的 README.md。你只需要一个 Hugging Face 账号、Hugging Face CLI 和 `pi-share-hf`。

还可以观看[这段视频](https://x.com/badlogicgames/status/2041151967695634619)，了解我是如何发布 `pi-mono` 会话的。

我定期在以下位置发布自己使用 `pi-mono` 的工作会话。

- [Hugging Face 上的 badlogicgames/pi-mono](https://huggingface.co/datasets/badlogicgames/pi-mono)

## 许可证

MIT

<p align="center">
  <a href="https://pi.dev">pi.dev</a> 域名由下方的 exe.dev 捐赠。
  <br /><br />
  <a href="https://exe.dev"><img src="packages/coding-agent/docs/images/exy.png" alt="吉祥物 Exy" width="48" /><br />exe.dev</a>
</p>
