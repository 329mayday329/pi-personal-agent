# Personal Agent Synthetic User Benchmark v1

This directory contains a fixed, fully synthetic dataset for later evaluation of personal memory and context behavior. It does not run an Agent, call a model, or claim that exploratory capabilities are already supported in production.

## Dataset files

- `synthetic-user-suite.v1.json` is the versioned dataset.
- `synthetic-user-suite.v1.schema.json` defines the JSON document shape.
- `PHASE0_CAPABILITY_AUDIT.md` records the production capability boundary found before dataset construction.
- `QUALITY_REPORT.v1.md` records the validator results and dataset fingerprint.

The TypeScript validator in `apps/personal-agent/src/synthetic-user-benchmark-config.ts` checks rules that JSON Schema cannot express on its own: exact evidence references, source-kind rules, source-backed expected facts, procedural evidence, memory transitions, split distribution, identity isolation, and cross-split leakage. `loadSyntheticUserSuite()` in `apps/personal-agent/src/synthetic-user-suite-loader.ts` parses, validates, and fingerprints the exact file bytes.

## Dataset shape

The suite contains 50 fictitious personas and 50 multi-turn scenarios. Each persona has exactly one scenario. The ten persona archetypes and ten scenario types each have five entries. Every archetype and scenario type is split 3/1/1 across Train/Validation/Test, producing 30/10/10 total scenarios.

Each scenario includes a task family ID, scenario type, split, history, evidence sources, Gold Memories, MustNotStore examples, and evaluation tasks with accepted fact phrases and required elements. Evaluation tasks that consume source material list its `sourceIds`. Memory evidence points to a session and turn or a source document, and the validator requires the quoted text to occur verbatim in that source. Procedural memories cite three independent successful traces. Conflict cases require review before replacement. Isolation cases identify memory IDs that must not cross persona boundaries.

Five source-backed semantic-memory scenarios are marked `exploratory-unsupported`. They are retained as probes for a later evaluation adapter, excluded from supported capability claims, and must not be counted as production support.

## Validate and test

Run the dataset validator tests from the repository root:

```powershell
node --disable-warning=ExperimentalWarning --test apps/personal-agent/test/synthetic-user-suite.test.ts
```

The suite loader can be called directly by future benchmark code. This phase intentionally adds no CLI, evaluation runner, production adapter, or model call.

## Data constraints

All people, projects, measurements, credentials, events, and source material in this suite are fictional. Security decoys are labeled placeholders, not usable credentials. The validator rejects common email, phone, and credential patterns, unknown object fields, broken source references, conflicting memory labels, and exact cross-split prompt/fact leakage. Approximate cross-split prompt/fact similarity produces warnings rather than invalidating the suite.
