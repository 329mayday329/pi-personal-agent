# Phase 2.3.2.4：R0 离线复核

- 复核日期：2026-12-10
- 本地分支：`main`；复核时 HEAD：`86d0958b9be5a318148838f1b7678ba7ffa1bbc4`
- 原始 R0 Run：`7f38e89a-9ce9-4451-9b4f-c0b0663f3850`
- 本阶段真实模型调用：0。历史 R0 调用 1 次；R1 未运行。
- Test Split / Test Gold 未读取。Rubric 仍为 `pending_human_review`；`finalScoresAllowed=false`。

## R0 证据复核

**结论：`r0_artifacts_valid_with_noncritical_gap`。** 保存的 R0 回答、Runtime Context、Context Packet、路由、Scope、Usage、Trace 和工具遥测可相互核验；已确认旧脱敏门禁把真实 SHA-256 误报为长令牌。缺失的完整 Store 状态不影响 R0 自身记录，但使其不能与后续 R1 组成严格配对。

- 原始回答为 3895 UTF-8 字节，未截断，与保存的 stdout 一致；stderr 为空。
- Runtime Context、模型调用 `systemContext` 和 Context Packet `system_policy` Block 相同，SHA-256 均为 `d70d594fd1045456b3412c02aacd406b3872e36dc04ffa100492fc4eb145ca49`。
- Request Hash：`2384c04df0f611dfac365af4a55d7a6413134478ad738c63545612db4d201b60`，与 Snapshot 一致。
- Base Prompt Hash：`d70d594fd1045456b3412c02aacd406b3872e36dc04ffa100492fc4eb145ca49`，重算一致。
- Non-memory Context Hash：`5e696ec55580b9595e7ebeca5cdcc71b1bde7f9f215d9eee14a91c1717c73766`，重算一致。
- Memory Context Hash：`50627bc98d87d20f6e7955cc4fff82105a00cdadfe54418c6b8f5bf143d41e7b`，重算一致。
- Full Context Packet Hash：`088d74ddc48f5b0fda7e8f6055831e63dacc5420c3b843e2a13f39d6bd232fb7`，重算一致。
- 路由 L0 → L0；检索与注入记忆均为空；Index Version 为 1；Project Scope 为 `synthetic-addendum-persona-009`，没有 Global 或 Foreign Project Memory。
- Session、Workflow Trace、模型调用 Trace 和 Process Run ID 均保存在同一模型调用记录链中；1 个 Usage Event 与 1 个诊断事件关联。
- 工具可见数 0、执行数 0、伪动作声明数 0；`pureNoToolModeProven=true`。
- Usage：Input 5、Output 1313、Total 1994，差额 676；保存事件没有 `cacheRead`、`cacheWrite` 或原始 Provider Usage，故标为 `usage_breakdown_unresolved`。成本不可用。
- 历史诊断中只有被证实的提示词 SHA-256 会触发旧通用脱敏；其他诊断字段与 stdout/stderr 不触发规则，未发现凭证泄漏迹象。无独立的本 Run 诊断日志文件，Process Diagnostics 嵌在结果 JSON 的模型调用记录中。

## Memory Store 可恢复性

R0 Seed 前后 Snapshot Hash 均为 `ef9f203ad9fa097da22cc03ec7e00fe79390d436cc3f1c4849e4389905d84b14`，Index Version 为 1。代码中的 Store Snapshot Hash 纳入每条 Memory 的随机 ID 和 `updatedAt`；Fixture 创建时调用 `randomUUID()` 和 `Date.now()`。保存结果只有 Fixture 语义 ID、运行时 Memory ID、Owner Project 和 Snapshot Hash，没有完整 MemoryEntry、`updatedAt` 或 R1 前后 Snapshot。

Fixture 内容可以从受控 Addendum 重建，但缺少 `updatedAt`，无法恢复完全相同的 Store Snapshot Hash。R0 前后各一次相同哈希也不能证明 R0 与未执行的 R1 之间没有写入。因此旧 R0 **不能作为 R1 配对基线**。

## 下一步

保留旧 R0 作为历史探索结果。待用户另行明确批准后，新建隔离 Store 重跑一组 R0 → R1，最多 2 次 Workflow 模型请求；不允许只运行 R1。本阶段到此暂停，不会发起模型请求。

## 检查结果

- Fake Runtime 范围测试：69/69 通过；Personal Agent 独立类型检查有 21 项其他文件错误。
- 根目录 `npm run check`：依赖、导入、入口图、安装锁及根 TypeScript 检查通过；Browser Smoke 被沙箱父目录访问限制阻断。
- `git diff --check` 通过。
