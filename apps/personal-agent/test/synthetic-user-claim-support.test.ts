import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewMemoryClaim } from "../src/synthetic-user-claim-support.ts";

test("accepts a supported Claim and records the same-model review output", async () => {
	const outputs = [JSON.stringify({ status: "supported" })];
	const review = await reviewMemoryClaim("季度数据必须沿用同一组样带。", "季度数据必须沿用同一组样带。", async () => {
		const output = outputs.shift();
		assert.ok(output);
		return output;
	});

	assert.equal(review.reviewer, "same_model_auxiliary");
	assert.deepEqual(review.result, { kind: "accepted", claim: "季度数据必须沿用同一组样带。" });
	assert.equal(review.steps[0]?.rawModelOutput, JSON.stringify({ status: "supported" }));
});

test("narrows a partially supported Claim and requires a second supported review", async () => {
	const outputs = [
		JSON.stringify({ status: "partially_supported", narrowedClaim: "季度数据必须沿用同一组样带。" }),
		JSON.stringify({ status: "supported" }),
	];
	const review = await reviewMemoryClaim("季度数据固定同一组样带，每季采样四次。", "季度数据必须沿用同一组样带。", async () => {
		const output = outputs.shift();
		assert.ok(output);
		return output;
	});

	assert.equal(review.steps.length, 2);
	assert.deepEqual(review.result, { kind: "accepted", claim: "季度数据必须沿用同一组样带。" });
});

test("accepts the compact status schema and retains optional legacy rationale", async () => {
	const review = await reviewMemoryClaim("Claim", "Quote", async () => JSON.stringify({
		status: "supported", rationale: "已有来源支持。",
	}));

	assert.equal(review.steps[0]?.rationale, "已有来源支持。");
	assert.deepEqual(review.result, { kind: "accepted", claim: "Claim" });
});

test("rejects unsupported Claims and keeps ambiguous Claims pending for owner review", async () => {
	const unsupported = await reviewMemoryClaim("未有来源的额外结论。", "仅有一条来源事实。", async () => JSON.stringify({
		status: "unsupported", rationale: "Quote 无法支持 Claim。",
	}));
	assert.deepEqual(unsupported.result, { kind: "rejected", reason: "unsupported" });

	const ambiguous = await reviewMemoryClaim("无法确认的结论。", "相关信息不完整。", async () => JSON.stringify({
		status: "ambiguous", rationale: "Quote 无法确定 Claim。",
	}));
	assert.deepEqual(ambiguous.result, { kind: "pending", claim: "无法确认的结论。", reason: "ambiguous" });
});

test("keeps malformed model review output pending and preserves it for manual review", async () => {
	const review = await reviewMemoryClaim("Claim", "Quote", async () => "not-json");
	assert.deepEqual(review.result, { kind: "pending", claim: "Claim", reason: "invalid_review_output" });
	assert.equal(review.steps[0]?.status, "ambiguous");
	assert.equal(review.steps[0]?.rawModelOutput, "not-json");
});

test("keeps a narrowed Claim pending if the second review cannot be parsed", async () => {
	const outputs = [
		JSON.stringify({ status: "partially_supported", rationale: "过宽。", narrowedClaim: "有来源支持的部分。" }),
		"not-json",
	];
	const review = await reviewMemoryClaim("原 Claim 包含无依据扩展。", "有来源支持的部分。", async () => {
		const output = outputs.shift();
		assert.ok(output);
		return output;
	});

	assert.deepEqual(review.result, { kind: "pending", claim: "有来源支持的部分。", reason: "invalid_review_output" });
	assert.equal(review.steps[1]?.rawModelOutput, "not-json");
});
