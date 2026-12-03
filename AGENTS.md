# 开发规范

## 对话风格

- 回答简短、精炼。
- 提交、议题、PR 评论或代码中不得使用表情符号。
- 省去客套和夸张的措辞。例如，用 “Thanks @user”，省去 “Thanks so much @user!”。
- 使用直截了当的技术语言。
- 用词简洁、清楚、易懂。遇到无法避免的术语，先解释再使用。
- 解释复杂的设计或问题时，先说清问题，再给出具体示例或简短的执行过程，最后说明解决方案。说明方案为何必要，并指出哪些复杂性可以省去。
- 优先描述具体行为并给出小例子。少用抽象概括、密集术语或缺乏说明的变更清单。
- 用户提出问题时，先回答，再编辑文件或运行实现相关的命令。
- 回应用户的反馈或分析时，先明确表示同意或不同意，再说明做了哪些改动。

## 代码质量

- 进行大范围修改前、编辑尚未完整检查的文件前，以及受托调查或审查时，都要通读相关文件。进行大范围修改时，不能只看搜索结果中的片段。
- 提出修复方案前，检查其他同类实现（适配器、提供方、命令）如何处理同一个问题，并沿用这一做法。如有偏离，说明原因。
- **禁止防御性编程。** 内部代码遵循已约定的类型和接口契约。禁止为假设中的内部异常添加重复校验、随意回退到默认值或吞掉错误。外部输入在信任边界校验，文件读取失败等实际错误按接口契约处理。
- 除非确有必要，否则不得使用 `any`。
- 不得用 `in` 区分有明确类型的联合类型成员，例如 `"report" in entry`。应使用带标签的联合类型，加上 `kind` 字段，再根据该字段执行 `switch`。`in` 只用于信任边界上类型未知的值（来自通信协议的输入、文件、Node 错误）、特性检测，以及已存储或已冻结且需要提升版本号才能更改的通信格式（在注释中说明）。
- 不得在运行时检查 TypeScript 已经保证的类型。不要对已有类型的参数、回调结果或声明使用 `typeof`、`instanceof`、`Array.isArray` 或结构守卫。只在明确的信任边界进行验证，例如来自通信协议的输入和需经 schema 校验的实参或参数。
- 不得通过序列化来比较值，包括用 `JSON.stringify`、规范化 JSON 或拼接文本键。即使没有变化，每次比较也会分配内存。两个引用指向同一个值时按引用身份比较，否则逐字段比较。例如，比较两个名称集合时，检查大小是否相等，以及每个名称是否都在另一个集合中。必须使用文本键时（如 `Map` 的键），只生成一次并保留。
- 只有一行且只有一个调用点的辅助函数应内联。
- 外部 API 的类型以 node_modules 中的定义为准。
- **禁止内联导入**，包括 `await import()`、`import("pkg").Type` 和动态类型导入。只使用顶层导入。
- 在 `packages/coding-agent` 中，通过 `src/config.ts` 中的辅助函数定位包内资源。禁止直接使用 `__dirname`。这些辅助函数兼顾源码工作区、npm 安装和独立二进制程序。
- 依赖过旧造成类型错误时，升级依赖。不得为此删减代码或降低实现标准。
- 根配置检查的文件（`packages/*/src`、`packages/*/test`、`packages/coding-agent/examples`）只能使用可擦除的 TypeScript 语法，以支持 Node 仅剥离类型的模式。禁止使用参数属性、`enum`、`namespace`/`module`、`import =`、`export =` 或其他需要转换并生成 JavaScript 的语法。显式声明字段并在构造函数中赋值。
- 删除看起来是有意保留的功能或代码前，务必先询问。
- 只有用户要求时才需要保留向后兼容性。
- 不得硬编码按键检查，例如 `matchesKey(keyData, "ctrl+x")`。把默认绑定添加到 `TUI_KEYBINDINGS`（`packages/tui`）或 `APP_KEYBINDINGS`（`packages/coding-agent`），以便用户配置。
- 不得直接修改 `packages/ai/src/models.generated.ts`。应更新 `packages/ai/catalog/` 中的目录定义（参见其中的 README），再重新生成。生成后的 `models.generated.ts` 差异可以一并提交，即使包含无关的上游模型元数据变化。`packages/ai/src/providers/data/` 中生成的模型数据已被 Git 忽略。禁止将这些数据加入暂存区，也不要在 Git 历史中查找它们。

## Chord v2 代码风格

编写或审查 Chord v2（`packages/chord/src/`）及其测试时，必须遵守以下规则。以 pi-durable 的源代码为范例。

- 文件。每个文件只处理一个概念，并以该概念命名。不要为单个辅助函数另建文件，也不要把无关内容堆在一起。首行用注释说明文件用途。先放导入，再放导出的类型，然后放公开入口。辅助函数按使用顺序放在入口下方，常量紧挨着最先使用它的代码。顶层声明之间留一空行。按概念拆分文件，一个概念占用较长的文件没有问题（约 1,000 行也可以）。同一文件出现第二个概念时才拆分。
- 函数。每个导出项都要有一行文档注释，说明其作用或保证。行内注释解释不明显的原因，如成本、竞态或已确定的规则，避免复述下一行代码。函数要短，只做一件事。写到约 40 行时应有理由，对带标签的联合类型使用单个 `switch` 是允许的。不得用布尔标志参数切换行为。改用两个函数或带标签的值。不要重复编写相同的代码行。先放必填参数，再放上下文 `context` 或 `ctx`，最后放可选参数。上下文与 Durable 一样必填，只有错误报告路径可以省略。
- 类型与检查。每种状态和结果都用带标签的联合类型表示。只有 TypeScript 无法表达已确定的不变量时才使用类型断言，并简短说明原因。保留的每项运行时检查都要说明服务于哪个信任边界，例如来自通信协议的输入、需经 schema 校验的参数和实参，或类型系统无法表达的声明规则。同一宿主内的值是普通数据，按约定视为不可变。不得为了强制不可变而复制、冻结或遍历这些值。只在设计决策要求时冻结 Chord 自己的元数据。无需为行为异常的适配器、调用方或本项目模块添加防御性代码。
- 开销与内存。热路径上只能执行设计决策要求的工作，包括遍历、复制、编译和每次调用时的分配。需要计数的工作由执行该工作的函数通过自己的上下文计数，禁止由调用方代为计数。缓存一律用 `WeakMap`，以其所属对象为键，并逐个添加垃圾回收（GC）测试。禁止模块级的强引用缓存。
- 命名与 API。使用设计中的术语，如 `params`、`binding`、`principal key`，以及已确定的 `ChordError` 错误码和原因。不要另造同义词。只导出后续层或应用需要的内容。不要增加开发模式、测试模式或用户未要求的选项。
- 测试。每个源文件对应一个测试文件，每种机制对应一个 `describe`，逐项覆盖该层规格列出的测试用例。通过内存遥测适配器验证开销约束，为每个缓存和绑定编写垃圾回收测试。每个切片还要在 `packages/chord/test/examples/NN-topic.ts` 中添加一个或多个可运行示例。每个示例只说明一个主题，跨切片连续编号，并作为 Chord 用户的参考。沿用 Durable 的 `test/examples/` 格式，文件开头说明示例内容和运行方法，各步骤带注释，并打印结果。
- 切片。Chord v2 按垂直切片开发（`packages/chord/docs/slices.md`）。实现者和审查者都要通读切片规格、`slices.md` 中的功能映射，以及整份 `packages/chord/docs/design.md`，并根据三者核对工作。切片规格中的设计章节引用只用于指引阅读。
- 延后工作。任何留到后续切片的工作都要在同一次变更中记入 `packages/chord/docs/slices.md` 中对应切片下的 “Carry-over” 小节。该切片的规格和实现都要包含本小节的每一项。
- 汇报前。从头到尾重读每个改动的文件，站在首次阅读者的角度检查。每个文件都应能顺着读懂，无须来回跳转。随后运行 `npm run check` 和该层的测试。

## 审查

- 有审查者（子代理或其他会话）先提交结果而其他审查仍在进行时，等待所有报告到齐，再提交一份涵盖所有发现的报告。

## 命令

- 修改代码后运行 `npm run check`。保留完整输出，禁止用 `tail` 截取。仅修改文档时无须运行。提交前修复所有错误、警告和提示。该命令不会运行测试。
- 根目录的检查和测试均不覆盖 `apps/p2`。修改 p2 后还要运行 `cd apps/p2 && npm run check`。p2 的测试命令是 `cd apps/p2 && npm test`，其中 TUI 测试需要 Node 26，浏览器测试需要 `CHROMIUM_BIN`。
- 需要 `dist/` 构建产物时，运行 `npm run build`。例如导入已构建包的测试或基准测试，以及 Durable 的 workerd 测试套件。Chord 和 Durable 的完整测试套件都需要这些产物。Chord 中启动 Node 进程或使用 esbuild 打包的测试会从 `dist/` 加载工作区包，其余测试按 Vitest 配置直接使用源码。Durable 会导入 pi-ai 的 `utils/*`，该路径没有源码导出。类型检查和 lint 使用 `npm run check`。
- 只有用户要求时才能运行 `npm test`。
- 禁止直接运行完整的 Vitest 测试套件。其中包含端到端测试，设置了端点或认证环境变量时会启用。要运行所有非端到端测试，请在仓库根目录运行 `./test.sh`，它只运行 `packages/*` 中的测试。也可以在对应包的根目录运行指定测试：
  - Vitest：`node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/specific.test.ts`
  - `packages/tui`（`node:test`）：`node --test test/specific.test.ts`
- 新建或修改测试文件后，运行该文件，并调整测试或实现，直到测试通过。
- `packages/coding-agent/test/suite/` 中的测试使用 `test/suite/harness.ts` 和 faux 模拟提供方。禁止使用真实的提供方 API、密钥或付费 token。
- 为修复 GitHub 议题编写回归测试时，在测试旁的注释中注明议题编号。
- 将临时脚本写入临时文件，例如放在 `/tmp`，运行后按需修改，使用完毕后删除。不要把多行脚本嵌进 `bash` 命令。

## 依赖与安装安全

- npm 依赖和锁文件的变更按代码变更审查。来自注册表的直接依赖必须锁定到确切版本，包括内部工作区依赖。
- 更新 `undici` 前，必须阅读目标版本的变更日志或发布说明，并评估其中的变更是否会影响功能。
- 本地补齐或更新依赖时使用 `npm install --ignore-scripts`，全新安装或 CI 安装使用 `npm ci --ignore-scripts`。只有用户要求时才运行生命周期脚本。
- 依赖元数据有变更时，用 `npm install --package-lock-only --ignore-scripts` 刷新 `package-lock.json`。
- 如需重新生成 `packages/coding-agent/install-lock/`，运行 `node scripts/generate-coding-agent-install-lock.mjs`，并用 `--check` 或 `npm run check` 验证。新增的依赖如带有生命周期脚本，必须经过审查，并在该脚本的允许列表中明确列出。禁止未经说明就添加。
- 除非设置 `PI_ALLOW_LOCKFILE_CHANGE=1`，否则提交前钩子会拦截锁文件提交。只有用户要求提交锁文件变更时才能绕过这项拦截。

## Git

多个 pi 会话可能在同一个工作目录中同时修改不同的文件。对本次修改范围之外的未暂存、已暂存或未跟踪文件执行 Git 操作，可能覆盖其他会话的工作。请遵守以下规则。

提交时：

- 有代码改动时，完成规定的检查后，必须用 `git commit` 提交本次改动，再用 `git push` 推送到当前分支对应的远程分支。仅修改文档等非代码文件时，只有用户要求才提交。
- 只提交你在本次会话中修改的文件。
- 暂存时明确列出路径（`git add <path1> <path2>`），禁止使用 `git add -A` 或 `git add .`。
- 提交前运行 `git status`，确认暂存区只有你修改的文件。
- `packages/ai/src/models.generated.ts` 始终可以随本次修改一起提交。
- 提交消息格式为 `{feat,fix,docs}[(ai,tui,agent,coding-agent)]: <中文说明>`。保留类型、作用域和代码标识符，有正文时同样使用中文。每个独立需求验证后单独提交。

禁止执行以下命令，以免破坏其他代理的工作或跳过检查。

- `git reset --hard`、`git checkout .`、`git clean -fd`、`git stash`、`git add -A`、`git add .`、`git commit --no-verify`。

遇到变基冲突时：

- 只解决自己修改过的文件中的冲突。
- 如果冲突出现在自己没修改过的文件中，中止变基并询问用户。
- 禁止强制推送。

## 议题与 PR

贡献者准入规则见 `CONTRIBUTING.md`，包括自动关闭流程、`lgtm`/`lgtmi` 和质量要求。

审查 PR 时：

- 只有用户明确要求时，才可以通过 `gh pr checkout`、`git switch` 或其他方式把工作区切换到 PR 分支。
- 用 `gh pr view`、`gh pr diff`、`gh api`，以及针对已获取引用的本地 `git show` 或 `git diff` 命令查看 PR 元数据、提交和补丁，无须切换分支。
- 如需查看 PR 中的文件内容，将内容读入临时文件，或直接使用 `git show <ref>:<path>`，无须切换分支。

创建议题时：

- 为所有受影响的包添加相应的 `pkg:*` 标签（`pkg:agent`、`pkg:ai`、`pkg:coding-agent`、`pkg:tui`）。

发布议题或 PR 评论时：

- 先将评论写入临时文件，再用 `gh issue/pr comment --body-file` 发布。禁止用 `--body` 传入多行 Markdown。
- 评论要简洁、聚焦技术，并沿用用户的语气。
- AI 发布的每条评论都必须以原始提示指定的 AI 生成声明收尾，例如 `` This comment is AI-generated by `/wr` ``。

通过提交关闭议题时：

- 提交消息中写入 `fixes #<number>` 或 `closes #<number>`，以便合并后自动关闭议题。涉及多个议题时，每个编号前都要写关键字，例如 `closes #1, closes #2`。`closes #1, #2` 只会关闭第一个。

## 编写 p2 插件代码

编写或审查 `apps/p2` 的插件代码前，包括服务端和 worker 插件部分、契约及存储，请通读 [apps/p2/docs/plugin-practices.md](apps/p2/docs/plugin-practices.md) 并遵循其中的规范。

## 开发 p4

开发 p4（`apps/p4` 下的基础层、插件或文档）前，先阅读 [apps/p4/docs/README.md](apps/p4/docs/README.md)，再按其中列出的顺序通读各份指南，并阅读它指定的目标 API。遵循这些文档的要求。

## 开发 p3（Pi Roam）的包

开发 `apps/p3` 下的 p3（Pi Roam）包前，先阅读 [apps/p3/docs/README.md](apps/p3/docs/README.md)，再按其中列出的顺序通读各份指南，并遵循其中的要求。p3 的指南和目标 API 已移到 `apps/p4/docs/`，p3 的 README 指向该目录。

## 构建 p2 的 Web 界面

构建或修改 p2 的 Web 界面（`apps/p2`）时，读取并遵循 [.pi/skills/p2-ui.md](.pi/skills/p2-ui.md)。

## 用 tmux 测试 pi 的交互模式

测试 pi 的交互模式时，读取并遵循 [.pi/skills/interactive-testing.md](.pi/skills/interactive-testing.md)。

## 变更日志

各包分别使用 `packages/*/CHANGELOG.md` 记录变更。

`## [Unreleased]` 下的子节包括 `### Breaking Changes`（需要迁移的 API 变更）、`### Added`、`### Changed`、`### Fixed`、`### Removed`。

规则：

- 所有新增条目都写在 `## [Unreleased]` 下。先通读整节，再把条目添加到现有子节末尾。禁止重复创建子节。
- 已发布版本的章节（例如 `## [0.12.2]`）不可更改。
- 目标分支不是 `main` 时，不要添加变更日志条目。

署名：

- 内部贡献（来自议题）：`Fixed foo bar ([#123](https://github.com/earendil-works/pi/issues/123))`
- 外部贡献：`Added feature X ([#456](https://github.com/earendil-works/pi/pull/456) by [@username](https://github.com/username))`

## 发布

准备发布、执行发布、验证或恢复发布时，读取并遵循 [.pi/skills/release.md](.pi/skills/release.md)。

## 用户覆盖规则

如果用户的指令与本文的任何规则冲突，先向用户明确确认是否覆盖该规则，再按确认后的指令执行。
