# Phase 2.3.2.4：诊断脱敏修复报告

- 复核日期：2026-12-10
- Git：`main`，复核时 HEAD 为 `86d0958b9be5a318148838f1b7678ba7ffa1bbc4`
- 本阶段真实模型调用：0。

## 根因

已保存的 R0 在 `--append-system-prompt` 后记录了 `[PROMPT_OMITTED sha256=…]`。该值来自运行时 `systemContext`；它与模型调用记录中的 `systemContextSha256`、实际 Runtime Context、Context Packet 的 `system_policy` 内容以及 Base Prompt Hash 完全一致。根据参数标志定位后，它位于历史 args[16]。

HEAD 中的旧实现将摘要写成普通字符串，随后旧版 `diagnosticsAreRedacted` 对整个 args 数组运行通用文本脱敏。`LONG_TOKEN` 将 64 位摘要改写为 `[REDACTED_LONG_TOKEN]`，造成内存中的诊断门禁误报。R0 JSON 落盘时摘要仍完整；本次通过旧实现源码、保存产物和旧脱敏器离线复现确认了根因。

## 修复

- Process Argument 改为带 `kind`、`name`、`source`、`value` 的结构化联合类型。
- 仅允许来自 `runtime_system_context`、名为 `systemContextSha256` 且格式正确的 SHA-256 保留原值。
- 凭证字段优先脱敏：API Key、Bearer、Cookie、Password、Secret、Token 等字段即使值看起来像 SHA-256 也不能透传；URL 参数和通用长令牌规则仍生效。
- 门禁检查结构化字段，敏感命名字段必须带脱敏标记并只保留 `[REDACTED]`；JSONL 写入和读取后，可信摘要仍可核验。

## 验证

- 脱敏器、Process Wrapper、R0/R1 Fake Runtime 范围测试：69 通过，0 失败；均未调用真实模型。
- 只读 Biome 检查 2869 个文件通过。根目录 `npm run check` 的依赖、导入、入口图、安装锁和两轮 TypeScript 检查通过；Browser Smoke 因沙箱无法访问父目录失败。
- Personal Agent 独立 TypeScript 检查发现 21 个其他文件上的类型错误；本阶段改动文件不在错误列表中，未扩大本阶段范围。
- `git diff --check` 通过。

## 本阶段变更文件 SHA-256

- `apps/personal-agent/src/synthetic-user-process-diagnostics.ts`：`1720b23f8574c292c5c4460a2f2f2f19f10d4d855517c55ac028afbc1e758ff3`
- `apps/personal-agent/src/synthetic-user-profile-rerun-runner.ts`：由结果 JSON 记录
- 三个相关测试文件：由结果 JSON 记录
