// Runs the synthetic Context Packet benchmark and prints its JSON report.

import { DEFAULT_CONTEXT_COMPRESSION_PROFILES, runContextBenchmark } from "./context-benchmark.ts";

const DEFAULT_CONTEXT_SCALE = 1;
const DEFAULT_SAMPLE_COUNT = 50;
const WARMUP_COUNT = 5;

const contextScale = parseInteger(process.argv[2], DEFAULT_CONTEXT_SCALE, "context scale", 1, 10);
const sampleCount = parseInteger(process.argv[3], DEFAULT_SAMPLE_COUNT, "sample count", 3, 1_000);
const maxInputTokens = parseInteger(process.argv[4], 15_000, "max input tokens", 3_001, 1_000_000);
const report = runContextBenchmark({
	contextScale,
	warmupCount: WARMUP_COUNT,
	sampleCount,
	budget: { maxInputTokens, maxOutputTokens: 2_000, safetyMarginTokens: 1_000 },
	compressionProfiles: DEFAULT_CONTEXT_COMPRESSION_PROFILES,
});
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

function parseInteger(value: string | undefined, fallback: number, name: string, minimum: number, maximum: number): number {
	if (value === undefined) return fallback;
	const parsed = Number(value);
	if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
		throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
	}
	return parsed;
}
