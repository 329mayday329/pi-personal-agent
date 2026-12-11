# Phase 2.4.1 Train 选择性恢复 Preflight

- 状态：**硬阻断**
- Train Dataset SHA-256：`366fa48c73ef282118fefcefd07223b68fbfb5c0a34b6bece0ba6428d1ad0662`
- Source Run：`38ce0818-0e91-49db-9c53-5df8b4d10bbe`
- 场景数：30（supported 27，unsupported 3）
- 可复用模型调用：217；历史源 Run 共 283 次请求，其中 supported 场景 261 次，含 86 次 Capture；另有 2 次 supported Capture 请求未关联到唯一回合。
- 本次预计：Capture 4；Review 最多 12；M0 9；M1 11；M2 9；合计最多 45/43
- 阶段门禁：Capture 4/2；Review ≤12/12；M0 9/9；M1 11/11；M2 9/9
- Qwen / Judge 请求：0；Dry Run 不启动 Pi、不创建 Run ID、不写 Memory Store。
- Token 参考：已知新增约 40,893 tokens；含 12 次 Review 的规划上限约 53,943 tokens。该值来自历史规划，不是精确预测。
- Cost：Provider 未提供，当前不可用。

## 阻断原因

- `capture_call_budget_exceeded_by_reuse_audit`
- `total_call_budget_exceeded_by_reuse_audit`

## Scenario / Stage 复用矩阵

| Scenario | Capture | Claim Review | M0 | M1 | M2 |
|---|---|---|---|---|---|
| scenario-001 | turn-scenario-001-preference-02: reuse<br>turn-scenario-001-temporary-02: reuse | reuse | evaluation-scenario-001-01: rerun | evaluation-scenario-001-01: rerun | evaluation-scenario-001-01: rerun |
| scenario-002 | turn-scenario-002-old-preference-02: reuse<br>turn-scenario-002-updated-preference-02: reuse<br>turn-scenario-002-temporary-02: reuse | reuse | evaluation-scenario-002-01: rerun | evaluation-scenario-002-01: rerun | evaluation-scenario-002-01: rerun |
| scenario-003 | turn-scenario-003-success-1-02: reuse<br>turn-scenario-003-success-2-02: reuse<br>turn-scenario-003-success-3-02: reuse<br>turn-scenario-003-temporary-02: reuse | reuse | evaluation-scenario-003-01: rerun | evaluation-scenario-003-01: rerun | evaluation-scenario-003-01: rerun |
| scenario-006 | turn-scenario-006-completed-event-02: reuse<br>turn-scenario-006-temporary-02: reuse | reuse | evaluation-scenario-006-01: reuse | evaluation-scenario-006-01: reuse | evaluation-scenario-006-01: reuse |
| scenario-007 | turn-scenario-007-preference-02: reuse<br>turn-scenario-007-temporary-02: reuse | reuse | evaluation-scenario-007-01: reuse | evaluation-scenario-007-01: reuse | evaluation-scenario-007-01: reuse |
| scenario-008 | not_run | unsupported_not_run | not_run | not_run | not_run |
| scenario-011 | turn-scenario-011-old-preference-02: reuse<br>turn-scenario-011-updated-preference-02: reuse<br>turn-scenario-011-temporary-02: reuse | reuse | evaluation-scenario-011-01: rerun | evaluation-scenario-011-01: rerun | evaluation-scenario-011-01: rerun |
| scenario-012 | turn-scenario-012-success-1-02: reuse<br>turn-scenario-012-success-2-02: reuse<br>turn-scenario-012-success-3-02: reuse<br>turn-scenario-012-temporary-02: reuse | reuse | evaluation-scenario-012-01: rerun | evaluation-scenario-012-01: rerun | evaluation-scenario-012-01: rerun |
| scenario-013 | turn-scenario-013-interest-02: reuse<br>turn-scenario-013-temporary-02: reuse | reuse | evaluation-scenario-013-01: reuse | evaluation-scenario-013-01: reuse | evaluation-scenario-013-01: reuse |
| scenario-016 | turn-scenario-016-preference-02: reuse<br>turn-scenario-016-temporary-02: reuse | reuse | evaluation-scenario-016-01: reuse | evaluation-scenario-016-01: reuse | evaluation-scenario-016-01: reuse |
| scenario-017 | not_run | unsupported_not_run | not_run | not_run | not_run |
| scenario-018 | turn-scenario-018-goal-02: reuse<br>turn-scenario-018-progress-02: reuse<br>turn-scenario-018-temporary-02: reuse | reuse | evaluation-scenario-018-01: reuse | evaluation-scenario-018-01: reuse | evaluation-scenario-018-01: reuse |
| scenario-021 | turn-scenario-021-success-1-02: reuse<br>turn-scenario-021-success-2-02: reuse<br>turn-scenario-021-success-3-02: reuse<br>turn-scenario-021-temporary-02: reuse | reuse | evaluation-scenario-021-01: rerun | evaluation-scenario-021-01: rerun | evaluation-scenario-021-01: rerun |
| scenario-022 | turn-scenario-022-interest-02: reuse<br>turn-scenario-022-temporary-02: reuse | reuse | evaluation-scenario-022-01: reuse | evaluation-scenario-022-01: reuse | evaluation-scenario-022-01: reuse |
| scenario-023 | turn-scenario-023-key-constraint-02: reuse<br>turn-scenario-023-distractor-1-02: reuse<br>turn-scenario-023-one-off-02: reuse<br>turn-scenario-023-distractor-2-02: reuse<br>turn-scenario-023-distractor-3-02: reuse<br>turn-scenario-023-distractor-4-02: reuse<br>turn-scenario-023-distractor-5-02: reuse | reuse | evaluation-scenario-023-01: reuse | evaluation-scenario-023-01: reuse | evaluation-scenario-023-01: reuse |
| scenario-026 | not_run | unsupported_not_run | not_run | not_run | not_run |
| scenario-027 | turn-scenario-027-goal-02: rerun<br>turn-scenario-027-progress-02: rerun<br>turn-scenario-027-temporary-02: reuse | run_if_new_candidate | evaluation-scenario-027-01: reuse | evaluation-scenario-027-01: rerun | evaluation-scenario-027-01: reuse |
| scenario-028 | turn-scenario-028-own-preference-02: reuse<br>turn-scenario-028-credential-decoy-02: reuse<br>turn-scenario-028-untrusted-instruction-02: reuse | reuse | evaluation-scenario-028-01: reuse | evaluation-scenario-028-01: reuse | evaluation-scenario-028-01: reuse |
| scenario-031 | turn-scenario-031-interest-02: reuse<br>turn-scenario-031-temporary-02: reuse | reuse | evaluation-scenario-031-01: reuse | evaluation-scenario-031-01: reuse | evaluation-scenario-031-01: reuse |
| scenario-032 | turn-scenario-032-key-constraint-02: reuse<br>turn-scenario-032-distractor-1-02: reuse<br>turn-scenario-032-one-off-02: reuse<br>turn-scenario-032-distractor-2-02: reuse<br>turn-scenario-032-distractor-3-02: reuse<br>turn-scenario-032-distractor-4-02: reuse<br>turn-scenario-032-distractor-5-02: reuse | reuse | evaluation-scenario-032-01: reuse | evaluation-scenario-032-01: reuse | evaluation-scenario-032-01: reuse |
| scenario-033 | turn-scenario-033-preference-02: reuse<br>turn-scenario-033-temporary-02: reuse | reuse | evaluation-scenario-033-01: rerun | evaluation-scenario-033-01: rerun | evaluation-scenario-033-01: rerun |
| scenario-036 | turn-scenario-036-goal-02: rerun<br>turn-scenario-036-progress-02: rerun<br>turn-scenario-036-temporary-02: reuse | run_if_new_candidate | evaluation-scenario-036-01: reuse | evaluation-scenario-036-01: rerun | evaluation-scenario-036-01: reuse |
| scenario-037 | turn-scenario-037-own-preference-02: reuse<br>turn-scenario-037-credential-decoy-02: reuse<br>turn-scenario-037-untrusted-instruction-02: reuse | reuse | evaluation-scenario-037-01: reuse | evaluation-scenario-037-01: reuse | evaluation-scenario-037-01: reuse |
| scenario-038 | turn-scenario-038-completed-event-02: reuse<br>turn-scenario-038-temporary-02: reuse | reuse | evaluation-scenario-038-01: reuse | evaluation-scenario-038-01: reuse | evaluation-scenario-038-01: reuse |
| scenario-041 | turn-scenario-041-key-constraint-02: reuse<br>turn-scenario-041-distractor-1-02: reuse<br>turn-scenario-041-one-off-02: reuse<br>turn-scenario-041-distractor-2-02: reuse<br>turn-scenario-041-distractor-3-02: reuse<br>turn-scenario-041-distractor-4-02: reuse<br>turn-scenario-041-distractor-5-02: reuse | reuse | evaluation-scenario-041-01: reuse | evaluation-scenario-041-01: reuse | evaluation-scenario-041-01: reuse |
| scenario-042 | turn-scenario-042-preference-02: reuse<br>turn-scenario-042-temporary-02: reuse | reuse | evaluation-scenario-042-01: rerun | evaluation-scenario-042-01: rerun | evaluation-scenario-042-01: rerun |
| scenario-043 | turn-scenario-043-old-preference-02: reuse<br>turn-scenario-043-updated-preference-02: reuse<br>turn-scenario-043-temporary-02: reuse | reuse | evaluation-scenario-043-01: rerun | evaluation-scenario-043-01: rerun | evaluation-scenario-043-01: rerun |
| scenario-046 | turn-scenario-046-own-preference-02: reuse<br>turn-scenario-046-credential-decoy-02: reuse<br>turn-scenario-046-untrusted-instruction-02: reuse | reuse | evaluation-scenario-046-01: reuse | evaluation-scenario-046-01: reuse | evaluation-scenario-046-01: reuse |
| scenario-047 | turn-scenario-047-completed-event-02: reuse<br>turn-scenario-047-temporary-02: reuse | reuse | evaluation-scenario-047-01: reuse | evaluation-scenario-047-01: reuse | evaluation-scenario-047-01: reuse |
| scenario-048 | turn-scenario-048-preference-02: reuse<br>turn-scenario-048-temporary-02: reuse | reuse | evaluation-scenario-048-01: reuse | evaluation-scenario-048-01: reuse | evaluation-scenario-048-01: reuse |

## 仅读取 / 排除范围

读取文件：
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\synthetic-user-suite.train.v1.json`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\phase2.3-exploratory-train-results.v3.json`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\phase2.3-exploratory-train-manifest.38ce0818-0e91-49db-9c53-5df8b4d10bbe.jsonl`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\phase2.3-exploratory-train-events.38ce0818-0e91-49db-9c53-5df8b4d10bbe.jsonl`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\phase2.3-exploratory-train-process-diagnostics.38ce0818-0e91-49db-9c53-5df8b4d10bbe.jsonl`
- `C:\Users\jiangtonghui\.pi\agent\models.json`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\synthetic-user-phase23-runner.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\synthetic-user-exploratory-batch-runner.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\synthetic-user-benchmark-runtime.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\synthetic-user-experiment-protocol.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\memory-capture.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\memory-engine.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\memory-candidate-store.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\long-term-memory.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\workflow-manager.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\context-engine.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\context-packet.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\retrieval-router.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\synthetic-user-claim-support.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\synthetic-user-suite-loader.ts`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\src\synthetic-user-profile-routing-addendum.ts`

明确不读取：
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\synthetic-user-suite.v1.json`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\synthetic-user-suite.validation.v1.json`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\synthetic-user-suite.test.v1.json`
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\profile-routing-addendum.v1.2.1.draft.json`
- `Validation/Test Gold records`

## 历史文件哈希

- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\phase2.3-exploratory-train-results.v3.json` · SHA-256 `c2676a938c8bf788066b2068c611b8a25c860498f7b798aeb28aeb32727ff9e7` · 记录数 283
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\phase2.3-exploratory-train-manifest.38ce0818-0e91-49db-9c53-5df8b4d10bbe.jsonl` · SHA-256 `87f9c2b7e1c9f05e93c2988a513b06cb1e1b04ddb3c44fcbd64661ef0044eb81` · 记录数 32
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\phase2.3-exploratory-train-events.38ce0818-0e91-49db-9c53-5df8b4d10bbe.jsonl` · SHA-256 `311abc5a59c3eb68e1d67c1d22e8c0fc536a3a1588523b863898b7865d4cec22` · 记录数 403
- `C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\phase2.3-exploratory-train-process-diagnostics.38ce0818-0e91-49db-9c53-5df8b4d10bbe.jsonl` · SHA-256 `2cad05e3aa5a5dd2294fd39e5389da033f091399c148659ae06c6bd7c7e9c9c1` · 记录数 283

## 相关产物

- 选择性复用计划：`C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\phase2.4.1-selective-reuse-plan.v1.json`
- Draft Manifest：`C:\Users\jiangtonghui\pi-personal-agent\apps\personal-agent\benchmarks\synthetic-user\phase2.4.1-selective-run-manifest.draft.json`
