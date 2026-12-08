import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewMemoryClaim } from "../src/synthetic-user-claim-support.ts";

test("accepts a supported Claim and records the same-model review output", async () => {
	const outputs = [JSON.stringify({ status: "supported", rationale: "Quote 覆盖了 Claim 的全部事实。" })];
	const review = await reviewMemoryClaim("季度数据必须沿用同一组样带。", "季度数据必须沿用同一组样带。", async () => {
		const output = outputs.shift();
		assert.ok(output);
		return output;
	});

	assert.equal(review.reviewer, "same_model_auxiliary");
	assert.deepEqual(review.result, { kind: "accepted", claim: "季度数据必须沿用同一组样带。" });
	assert.equal(review.steps[0]?.rawModelOutput, JSON.stringify({ status: "supported", rationale: "Quote 覆盖了 Claim 的全部事实。" }));
});

test("narrows a partially supported Claim and requires a second supported review", async () => {
	const outputs = [
		JSON.stringify({ status: "partially_supported", rationale: "Claim 加入了未提及的采样频次。", narrowedClaim: "季度数据必须沿用同一组样带。" }),
		JSON.stringify({ status: "supported", rationale: "Quote 支持缩窄后的 Claim。" }),
	];
	const review = await reviewMemoryClaim("季度数据固定同一组样带，每季采样四次。", "季度数据必须沿用同一组样带。", async () => {
		const output = outputs.shift();
		assert.ok(output);
		return output;
	});

	assert.equal(review.steps.length, 2);
	assert.deepEqual(review.result, { kind: "accepted", claim: "季度数据必须沿用同一组样带。" });
});

test("keeps unsupported and ambiguous Claims out of the automatic candidate path", async () => {
	for (const status of ["unsupported", "ambiguous"] as const) {
		const review = await reviewMemoryClaim("未有来源的额外结论。", "仅有一条来源事实。", async () => JSON.stringify({
			status, rationale: "Quote 无法支持 Claim。",
		}));
		assert.deepEqual(review.result, { kind: "rejected", reason: status });
	}
});

test("rejects malformed model review output at the provider boundary", async () => {
	await assert.rejects(
		() => reviewMemoryClaim("Claim", "Quote", async () => "not-json"),
		/SyntaxError/,
	);
});
