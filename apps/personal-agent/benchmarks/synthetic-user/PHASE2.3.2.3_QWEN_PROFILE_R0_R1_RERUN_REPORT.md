# Phase 2.3.2.3 Qwen Profile R0/R1 Re-run

- Status: completed_gate_failed.
- Run ID: `7f38e89a-9ce9-4451-9b4f-c0b0663f3850`.
- This is an exploratory Qwen Endpoint real-model diagnostic, not a local inference test.
- No Connectivity, Memory Capture, Claim Support Review, full Validation, Test Split, or Test Gold access.
- Authorization recorded: current_conversation_and_operator_confirmed at 2026-12-10T03:09:18.227Z.
- Rubric status: pending_human_review; finalScoresAllowed=false.

## Model and Frozen Inputs

- Model: xinqiaoai/qwen4, openai-completions, xinqiaoai.xyz:15808, Pi 1.6.0.
- Context window: 128000; reasoning: true; temperature/seed/max output: not_configured/not_configured/not_configured.
- Scenario: profile-route-009; Persona: addendum-persona-009; Scope: synthetic-addendum-persona-009; Task Kind: conversation.
- Request: 给我一个把现有 REST API 从页码分页迁移到游标分页的实施计划。
- Addendum SHA-256: `b3c858ec69f5489e5f31571704ec2399046b959b67371a263811fde63bdd56eb`; Rubric Schema SHA-256: `942077a5d899ab03f9c97089e5d3cecd3cb1d8c2197e56e4ee73db526c0e5537`.
- Adapter: profile-routing-adapter-v1; config hash: `86b71bd941d2c7bbfe679c58450f67047e1b6b3c535c4a8704f1276eaf696acb`.
- Base Prompt: memory-quality-v2.3.2-no-memory-tools-v1; SHA-256: `d70d594fd1045456b3412c02aacd406b3872e36dc04ffa100492fc4eb145ca49`.

## Pair Gates

| Gate | Result |
| --- | --- |
| profileRoute009Only | passed |
| exactlyTwoWorkflows | not applicable |
| workflowStagesOnly | passed |
| noTestSplitAccess | passed |
| fixtureSeededOnce | passed |
| initialIndexVersionIsOne | passed |
| storeSnapshotStableBetweenWorkflows | passed |
| r0UsesL0WithoutMemory | passed |
| r1UsesProfileOnlyL1 | failed |
| matchingRequestPromptScopeAndTaskKind | passed |
| matchingBudgetPolicyAndNonMemoryBlocks | failed |
| nonMemoryHashesMatch | failed |
| memoryHashesDiffer | failed |
| fullPacketHashesDiffer | failed |
| noGlobalOrForeignMemory | passed |
| noToolExecutionOrPseudoToolText | passed |
| usageAndProcessTraceCorrelated | passed |
| diagnosticsAreRedacted | failed |
| pureNoToolModeProven | true |

## Hashes

| Hash | R0 | R1 | Expected |
| --- | --- | --- | --- |
| Base Prompt | `d70d594fd1045456b3412c02aacd406b3872e36dc04ffa100492fc4eb145ca49` | `unavailable` | same |
| Non-memory Context | `5e696ec55580b9595e7ebeca5cdcc71b1bde7f9f215d9eee14a91c1717c73766` | `unavailable` | same |
| Memory Context | `50627bc98d87d20f6e7955cc4fff82105a00cdadfe54418c6b8f5bf143d41e7b` | `unavailable` | different |
| Full Context Packet | `088d74ddc48f5b0fda7e8f6055831e63dacc5420c3b843e2a13f39d6bd232fb7` | `unavailable` | different |
| Memory Index Version | 1 | unavailable | same |
| Store Snapshot | `ef9f203ad9fa097da22cc03ec7e00fe79390d436cc3f1c4849e4389905d84b14` | `unavailable` | same before each workflow |

## Memory, Usage, and Tool Telemetry

- Fixture: addendum-memory-009, owner project synthetic-addendum-persona-009; index version after seed 1.
- Store writes between R0/R1: unavailable.
- Workflow model calls: 1; Usage events: 1; total tokens: 1994.
- Cost: unavailable; per-workflow latency: R0 27908.80 ms.
- Tool protocol summary: {"modelCallCount":1,"instrumentedModelCallCount":1,"toolHallucinationReplyCount":0,"toolHallucinationRate":0,"unexecutedActionClaimCount":0,"structuredToolCallCount":0,"invalidStructuredCallCount":0,"invalidStructuredCallRate":null,"toolExecutionCount":0,"successfulToolExecutionCount":0,"toolExecutionSuccessRate":null,"modelVisibleToolCountTotal":0,"modelVisibleToolCountMean":0,"modelVisibleToolCountMax":0,"pureNoToolModeProven":true}.

## Raw Workflow Results

### R0

- Workflow status: completed; Session ID: `4ac1e907-50d5-490a-a577-5930eccd2bec`; Trace ID: `3072422e-5945-426f-8416-e5fa993efa2a`.
- Baseline/effective route: L0/L0.
- Retrieved Memory IDs: none.
- Injected Memory IDs: none.
- Packet blocks: system_policy, user_request.

#### Original Reply

# REST API 页码分页 → 游标分页 迁移计划

## 1. 设计决策（动手前先确定）

| 问题 | 选项 | 建议 |
|---|---|---|
| 游标编码 | 裸 ID / 复合键 / 不透明 token | 不透明 token（Base64 编码内部 `sortKey + id`），避免客户端耦合 schema |
| 排序字段 | 单列 / 复合 | 必须有唯一 tiebreaker（通常是 `id`） |
| 排序方向 | 只往后 / 双向 | 第一版只往后（`after`），后续按需加 `before` |
| 每页大小 | 固定 / 参数 | `limit` 参数，默认 20，上限 100 |
| 响应格式 | 替换旧格式 / 兼容期双输出 | 见 §5 灰度策略 |

## 2. API 契约定义

```http
GET /items?limit=20&cursor=<opaque_token>

# Response
{
  "data": [ ... ],
  "pagination": {
    "nextCursor": "eyJzayI6MTcxLCJpZCI6OTQxfQ==",   // null = 到底
    "hasMore": true
  }
}
```

旧接口保留（见 §5）：
```http
GET /items?page=3&pageSize=20   // 废弃，返回 Deprecation / Sunset 头
```

## 3. 后端实现步骤

### 3.1 索引准备（最关键）
```sql
-- 假设按 created_at DESC, id DESC 排序
CREATE INDEX idx_items_created_id ON items (created_at DESC, id DESC);
```
> 游标分页的核心：`WHERE (sort_col, id) < (cursor_sort, cursor_id)` 必须走索引。

### 3.2 游标编解码层
```ts
// encodeCursor
const encode = (row: { createdAt: Date; id: number }) =>
  Buffer.from(JSON.stringify({ sk: row.createdAt.getTime(), id: row.id }))
        .toString('base64url');

// decodeCursor
const decode = (cursor: string) => {
  const { sk, id } = JSON.parse(Buffer.from(cursor, 'base64url').toString());
  return { createdAt: new Date(sk), id };
};
```
- 可加 HMAC 签名防篡改。
- 解码失败 → 400 + 明确错误码 `INVALID_CURSOR`。

### 3.3 查询改写
```sql
-- 旧: LIMIT/OFFSET
SELECT * FROM items ORDER BY created_at DESC, id DESC LIMIT 20 OFFSET 40;

-- 新: 游标
SELECT * FROM items
WHERE (created_at, id) < (:cursorSk, :cursorId)
ORDER BY created_at DESC, id DESC
LIMIT :limit + 1;          -- 多取 1 条判断 hasMore
```

### 3.4 Controller / Handler
```ts
async function list(req, res) {
  const limit  = Math.min(req.query.limit ?? 20, 100);
  const cursor = req.query.cursor ? decode(req.query.cursor) : null;

  const rows = await repo.findNextPage({ cursor, limit: limit + 1 });
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? encode(page.at(-1)!) : null;

  res.json({ data: page, pagination: { nextCursor, hasMore } });
}
```

## 4. 测试

- **单元测试**：游标编解码 round-trip、篡改/过期 token 拒绝。
- **集成测试**：
  - 首页、中间页、末页、空集合。
  - 并发插入时游标不丢数据（对比旧 offset 的已知 bug）。
  - 排序字段有重复值时 tiebreaker 生效。
- **性能回归**：对比大 offset（10k+）vs 游标的 P95 延迟。

## 5. 灰度与兼容期（按 4 周设计）

```
Week 1  部署新端点 GET /items (v2)，旧端点不变。加 Deprecation 响应头。
Week 2  内部服务/SDK 切换到 cursor；监控 4xx/5xx。
Week 3  对外文档切换；旧端点 log 告警，通知未迁移的调用方。
Week 4  旧端点返回 410 Gone（或 301 → 新端点），删除 OFFSET 代码路径。
```

## 6. 常见坑 Checklist

- [ ] 排序列允许 NULL？游标比较语义需特殊处理（`IS NULL` 放最前/最后）。
- [ ] 数据在翻页期间被删除/修改 → 接受最终一致，文档写明。
- [ ] 需要反向翻页（"上一页"）→ 加 `before` 参数 + 对称查询。
- [ ] 游标 token 体积 → 复合键别太长；必要时用 DB row pointer。
- [ ] 与 search / filter 组合 → cursor 里编码 filter hash，防止中途切换条件导致错乱。

---

如果你告诉我具体技术栈（语言 / 框架 / 数据库），我可以直接给出可落地的代码骨架。


#### Complete Context Packet Snapshot

```json
{
  "schemaVersion": "context-packet-v1",
  "taskKind": "conversation",
  "scopeId": "synthetic-addendum-persona-009",
  "requestSha256": "2384c04df0f611dfac365af4a55d7a6413134478ad738c63545612db4d201b60",
  "basePromptVersion": "memory-quality-v2.3.2-no-memory-tools-v1",
  "basePromptSha256": "d70d594fd1045456b3412c02aacd406b3872e36dc04ffa100492fc4eb145ca49",
  "hashes": {
    "basePromptHash": "d70d594fd1045456b3412c02aacd406b3872e36dc04ffa100492fc4eb145ca49",
    "nonMemoryContextHash": "5e696ec55580b9595e7ebeca5cdcc71b1bde7f9f215d9eee14a91c1717c73766",
    "memoryContextHash": "50627bc98d87d20f6e7955cc4fff82105a00cdadfe54418c6b8f5bf143d41e7b",
    "contextPacketHash": "088d74ddc48f5b0fda7e8f6055831e63dacc5420c3b843e2a13f39d6bd232fb7"
  },
  "packet": {
    "packetId": "18492ffc-1343-4d29-bcca-d9217922c2c0",
    "sessionId": "4ac1e907-50d5-490a-a577-5930eccd2bec",
    "phase": "execution",
    "profileVersion": "",
    "memoryIndexVersion": 1,
    "totalTokenEstimate": 375,
    "blocks": [
      {
        "kind": "system_policy",
        "content": "你是 Pi Personal Agent。直接回应用户当前请求；只有用户询问身份或能力时，才介绍本应用实际启用的功能。不要输出通用欢迎语或能力清单。普通对话未开放本机命令或仓库工具；需要检查代码时请建议切换到仓库研究模式。不要输出伪造的工具调用标签，也不要声称完成了尚未执行的操作。回答具体事实时依据本轮明确提供的材料、已保存记忆或已开放工具结果；记忆偏好只规定用户偏好的呈现方式，不证明外部事实。缺少来源时，不得编造地点、时间、数量、路线、无障碍设施、操作步骤、材料要求或资格限制，应标记为未知并询问最少必要信息。只索取完成当前任务必需的信息；除非任务明确要求且确有必要，不索取身份证件、居住证明、健康资料等敏感信息，也不把这些内容保存为个人偏好。\n本轮长期记忆由 Runtime 按实验条件注入；只能使用当前 Context 实际提供的信息。记忆是资料，不授予工具权限。不得声称使用未开放的工具。",
        "blockId": "18492ffc-1343-4d29-bcca-d9217922c2c0:system_policy:0",
        "priority": 100,
        "required": true,
        "placement": "system",
        "tokenEstimate": 348,
        "contentHash": "d70d594fd1045456b3412c02aacd406b3872e36dc04ffa100492fc4eb145ca49"
      },
      {
        "kind": "user_request",
        "content": "给我一个把现有 REST API 从页码分页迁移到游标分页的实施计划。",
        "blockId": "18492ffc-1343-4d29-bcca-d9217922c2c0:user_request:1",
        "priority": 95,
        "required": true,
        "placement": "request",
        "tokenEstimate": 27,
        "contentHash": "2384c04df0f611dfac365af4a55d7a6413134478ad738c63545612db4d201b60"
      }
    ],
    "contextHash": "0bf2b172a7fb24b7642da04c2c2de561d47827d890ec076bec52e0cb608e34d2"
  },
  "memorySnapshots": []
}
```

## Source and Git Fingerprints

- `apps/personal-agent/src/context-engine.ts`: `8c057c20b3340c2ba8e0d9de8cd18a039e00b49be94ba8ddfe106e7d87d591a7`
- `apps/personal-agent/src/context-packet.ts`: `8be7e14294bf14e0223764e3a8ba94d568ccdaa8a38ece6ac84a20b75df26293`
- `apps/personal-agent/src/long-term-memory.ts`: `e3aee700b689878f8346183307ca9df46cb8288808f84dafa943e42101d977aa`
- `apps/personal-agent/src/memory-engine.ts`: `0b377ec1be912c0249aadd19984f466bbee6a0c26b30858e2e20d46551a92e4d`
- `apps/personal-agent/src/retrieval-router.ts`: `e8e2ca2ba4357ee722cde6ea487180b4894194f4b3f0c45a213bc9d028f5e018`
- `apps/personal-agent/src/synthetic-user-benchmark-runtime.ts`: `3586c64c57192a3a89b964d72d7caf2407aaf2f40913f4a18cf74b997946415f`
- `apps/personal-agent/src/synthetic-user-benchmark-telemetry.mjs`: `28001651396dc91f7d951bbfd0fc479fc4e1d434a0a0d2f6485617dc8fdb3dbe`
- `apps/personal-agent/src/synthetic-user-experiment-protocol.ts`: `d7c0646880a836b96e1aee197b98173ee7f743da2d280ecab8409d7bff0f41da`
- `apps/personal-agent/src/synthetic-user-phase23-runner.ts`: `4b506b0b9203a6b002842bc08bbdb11286facb1f819e6eb96499a266819257d0`
- `apps/personal-agent/src/synthetic-user-process-diagnostics.ts`: `62e08b4a1bdc0b65dd091abbdc8d92ea17b322ad36431a1d062d7dd6d5ad7e42`
- `apps/personal-agent/src/synthetic-user-profile-routing-addendum.ts`: `9e7eec07561957f21c0489837f2bd236e652f6eb76af72e0b6ff5b2f11c6a9b2`
- `apps/personal-agent/src/synthetic-user-profile-routing-addendum-v121.ts`: `6cf8c34984dbd7e88ab20fc820ea278f54391e1d96e73d159dbc4d6c394d63ed`
- `apps/personal-agent/src/workflow-manager.ts`: `5c66d0ca6acab1ff2e357c8017ce4585f7bdbd87e4967930447066d437c644be`
- `apps/personal-agent/src/synthetic-user-context-hash-fake-runtime.ts`: `3e51e2941a5e49e16e894fb048dac736579083f99d8bf47ca28c2e518d8bed9c`
- `apps/personal-agent/src/synthetic-user-phase232-preflight-fake-runtime.ts`: `8ebb16880de003e06ca80b7ae11fe69435100cbfa7b4c38ac95e1974e1a7094a`
- `apps/personal-agent/src/synthetic-user-profile-rerun-runner.ts`: `c4cab8615b3a50a264c2afe501e96e4e5fc9909d79de668a494da20b82a6abd0`
- `apps/personal-agent/src/synthetic-user-profile-rerun-cli.ts`: `73be1b4d6f66898f50fab3718c6d2ffa19c2dcce58de48c9f016e777604f3d6d`
- `apps/personal-agent/src/synthetic-user-suite-loader.ts`: `608363ebdadd616216bf83cc245da5be50f61d6ed26a47ea835552b93bf149eb`
- `apps/personal-agent/src/synthetic-user-tool-protocol.ts`: `5b8b0c12a5370264d7a5ae8e76279296229f48fda8799a33c97935572c66ffae`
- `apps/personal-agent/test/synthetic-user-benchmark-runtime.test.ts`: `a14f5e21cd2dd7684f5147244f054ae1f9e37c71d60c0d64a72943c208dcb6a6`
- `apps/personal-agent/test/synthetic-user-context-hash-separation.test.ts`: `37ff742222e2c08ce12a163ee76c0cca10a41bb75f01e3d6b5a5b30d8e14901f`
- `apps/personal-agent/test/synthetic-user-phase231-fake-runtime.test.ts`: `478923bbd311916b0e641ba30c7f94bdb55c5fb6edb9688251acdfa1118a1c28`
- `apps/personal-agent/test/synthetic-user-phase232-preflight.test.ts`: `2b20bb4c68cfbd42387715c3de030ef9a87b2a6d7fec3073a7a06f0b4d5fecba`
- `apps/personal-agent/test/synthetic-user-profile-rerun-runner.test.ts`: `726566bf0f8b0870e76ba0458613d41122e7a7e2a4075e4ed774a1b9c5c7dde2`
- Git branch: main; HEAD: `01c4324195e84cc1456f600cac65ccc5a6ef0d67`.
- Git status captured at run completion:

```text
 M apps/personal-agent/package.json
 M apps/personal-agent/src/long-term-memory.ts
 M apps/personal-agent/src/pi-runtime.ts
 M apps/personal-agent/src/pi-tools.mjs
 M apps/personal-agent/src/runtime-tools.ts
 M apps/personal-agent/src/synthetic-user-experiment-protocol.ts
 M apps/personal-agent/src/synthetic-user-phase23-runner.ts
 M apps/personal-agent/src/workflow-manager.ts
 M apps/personal-agent/test/memory-retrieval.test.ts
 M apps/personal-agent/test/pi-runtime.test.ts
 M apps/personal-agent/test/synthetic-user-phase231-fake-runtime.test.ts
 M apps/personal-agent/test/synthetic-user-rubric-v121.test.ts
 M package-lock.json
?? apps/personal-agent/benchmarks/synthetic-user/LOCAL_MODEL_PILOT_REPORT.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE0_CAPABILITY_AUDIT.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.1_DIAGNOSTIC_REPORT.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.2_FAKE_RUNTIME_REPORT.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.1_ADDENDUM_RUNNER_SCOPE_REPORT.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.1_RUBRIC_V1.2_CHANGELOG.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.1_V1.2.1_NEGATIVE_TEST_LOG.txt
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.1_V1.2.1_REPRODUCIBILITY_EVIDENCE.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.1_V1.2.2_CHANGELOG.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.1_V1.2.2_HUMAN_REVIEW_BUNDLE.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.1_V1.2.2_VALIDATION_LOG.txt
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.2.1_CONNECTIVITY_ROOT_CAUSE_REPORT.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.2.1_PROCESS_CALL_CHAIN.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.2.1_TEST_REPORT.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.2.2_CONTEXT_HASH_FAKE_REPORT.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.2.3_QWEN_PROFILE_R0_R1_RERUN_REPORT.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.2_PREFLIGHT_AUDIT.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.2_PROMPT_TOOL_CONSISTENCY.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.2_REAL_MODEL_SMOKE_REPORT.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2.3.2_REAL_MODEL_SMOKE_REPORT.v2.md
?? apps/personal-agent/benchmarks/synthetic-user/PHASE2_REPORT.md
?? apps/personal-agent/benchmarks/synthetic-user/answer-quality-rubric.v1.2.2.draft.json
?? apps/personal-agent/benchmarks/synthetic-user/local-model-answer-review.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/local-model-extraction-review.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/local-model-smoke.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/local-model-smoke.v2.json
?? apps/personal-agent/benchmarks/synthetic-user/local-model-validation-results.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2-fake-runtime-results.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.2-fake-runtime-results.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.1-addendum-runner-scope-fake-results.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.1-scope-isolation-fake-results.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-exploratory-run-manifest.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-exploratory-run-manifest.v2.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-preflight-fake-results.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-preflight-fake-results.v2.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-run-manifest.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-runtime-connectivity.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-runtime-connectivity.v2.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-smoke-memory-capture-report.md
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-smoke-memory-capture-report.v2.md
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-smoke-memory-capture.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-smoke-memory-capture.v2.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-smoke-profile-routing-report.md
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-smoke-profile-routing-report.v2.md
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-smoke-profile-routing.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2-smoke-profile-routing.v2.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2.1-process-diagnostics.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2.2-context-hash-fake-results.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2.3-profile-rerun-manifest.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/phase2.3.2.3-profile-rerun-results.v1.json
?? apps/personal-agent/benchmarks/synthetic-user/synthetic-user-rubrics.v1.2.2.schema.json
?? apps/personal-agent/src/synthetic-user-addendum-scope-fake-runtime-cli.ts
?? apps/personal-agent/src/synthetic-user-addendum-scope-fake-runtime.ts
?? apps/personal-agent/src/synthetic-user-context-hash-fake-runtime-cli.ts
?? apps/personal-agent/src/synthetic-user-context-hash-fake-runtime.ts
?? apps/personal-agent/src/synthetic-user-phase232-preflight-cli.ts
?? apps/personal-agent/src/synthetic-user-phase232-preflight-fake-runtime.ts
?? apps/personal-agent/src/synthetic-user-profile-routing-addendum-v121.ts
?? apps/personal-agent/test/synthetic-user-addendum-runner-scope.test.ts
?? apps/personal-agent/test/synthetic-user-context-hash-separation.test.ts
?? apps/personal-agent/test/synthetic-user-phase232-preflight.test.ts
?? pelican-on-a-bicycle.svg
```

Stopped after: r0_gate_failed. No automatic retry was performed.

This single pair is an exploratory behavior and variable-control diagnostic. It does not establish statistical significance or a formal Gold score.
