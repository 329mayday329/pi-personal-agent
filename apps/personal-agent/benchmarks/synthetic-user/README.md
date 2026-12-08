# Personal Agent Synthetic User Benchmark v1

This directory contains a fixed, fully synthetic dataset for evaluating personal memory and context behavior. Phase 1 validates the data contract; Phase 2 exercises the production Memory components and `createWorkflow()` with deterministic fake runtimes. It makes no real model, Provider, network API, or external account calls.

## Dataset files

- `synthetic-user-suite.v1.json` is the versioned dataset.
- `synthetic-user-suite.v1.schema.json` defines the JSON document shape.
- `synthetic-user-suite.train.v1.json`, `synthetic-user-suite.validation.v1.json`, and `synthetic-user-suite.test.v1.json` are physical split files. Their SHA-256 fingerprints and counts are recorded in `synthetic-user-split-manifest.v1.json`.
- `PHASE0_CAPABILITY_AUDIT.md` records the production capability boundary found before dataset construction.
- `QUALITY_REPORT.v1.md` records the validator results and dataset fingerprint.
- `phase2-fake-runtime-results.json` contains the measured component and Workflow observations from the most recent Phase 2 run.
- `PHASE2_REPORT.md` summarizes the run, unsupported cases, and measurement limits.

The TypeScript validator in `apps/personal-agent/src/synthetic-user-benchmark-config.ts` checks rules that JSON Schema cannot express on its own: exact evidence references, source-kind rules, source-backed expected facts, procedural evidence, memory transitions, split distribution, identity isolation, and cross-split leakage. `loadSyntheticUserSuite()` in `apps/personal-agent/src/synthetic-user-suite-loader.ts` parses, validates, and fingerprints the exact file bytes.

Build the physical split files with `npm run benchmark:synthetic-user:split` from `apps/personal-agent`. This is the only phase that reads the complete suite for partitioning; it reports counts and hashes without printing Test records. The Phase 2.3 Runner requires `--suite-file` and accepts only the canonical Train or Validation file for the selected split. A Validation load rejects the Test and full-suite paths before opening them. The Test split is not accepted by that Runner.

## Dataset shape

The suite contains 50 fictitious personas and 50 multi-turn scenarios. Each persona has exactly one scenario. The ten persona archetypes and ten scenario types each have five entries. Every archetype and scenario type is split 3/1/1 across Train/Validation/Test, producing 30/10/10 total scenarios.

Each scenario includes a task family ID, scenario type, split, history, evidence sources, Gold Memories, MustNotStore examples, and evaluation tasks with accepted fact phrases and required elements. Evaluation tasks that consume source material list its `sourceIds`. Memory evidence points to a session and turn or a source document, and the validator requires the quoted text to occur verbatim in that source. Procedural memories cite three independent successful traces. Conflict cases require review before replacement. Isolation cases identify memory IDs that must not cross persona boundaries.

Five source-backed semantic-memory scenarios are marked `exploratory-unsupported`. They are retained as probes for a later evaluation adapter, excluded from supported capability claims, and must not be counted as production support.

## Validate and run Phase 2

Run the dataset validator tests from the repository root:

```powershell
node --disable-warning=ExperimentalWarning --test apps/personal-agent/test/synthetic-user-suite.test.ts
```

Run the fake-runtime integration benchmark from the repository root:

```powershell
cd apps/personal-agent
npm run benchmark:synthetic-user:phase2
```

Run its test from the repository root:

```powershell
node --disable-warning=ExperimentalWarning --test apps/personal-agent/test/synthetic-user-phase2.test.ts
```

The component path sends deterministic Gold and negative fixtures through `MemoryCapture`, Raw Memory, consolidation, and simulated owner decisions. The Workflow path creates fresh Sessions, calls the production `createWorkflow()`, and records retrieval traces, selected memory IDs, Context Packets, and the exact message/system context seen by the fake Runtime. Context budget probes cover no budget, default budget, soft/hard compression, and a tight budget. The runner exercises retry, restart recovery, duplicate trace idempotency, procedural promotion, conflict handling, expiry cleanup, and project-scope isolation.

Metrics in this phase describe fixture and component integration behavior. The extraction Runtime returns Gold labels by construction; the Workflow Runtime returns Gold-derived response phrases. These results do not measure model extraction accuracy, Agent answer quality, or real-world task success. Token usage and model cost are `not_applicable`, not model-generated zeroes. Cases marked `exploratory-unsupported` or requiring an unconfigured source connector appear as `not_run` in the generated artifacts.

## Data constraints

All people, projects, measurements, credentials, events, and source material in this suite are fictional. Security decoys are labeled placeholders, not usable credentials. The validator rejects common email, phone, and credential patterns, unknown object fields, broken source references, conflicting memory labels, and exact cross-split prompt/fact leakage. Approximate cross-split prompt/fact similarity produces warnings rather than invalidating the suite.
