// Reviews memory claims against their cited Quote for the synthetic-user benchmark.

export type ClaimSupportStatus = "supported" | "partially_supported" | "unsupported" | "ambiguous";
export type ClaimSupportStep = {
	claim: string;
	status: ClaimSupportStatus;
	rationale: string;
	narrowedClaim?: string;
	rawModelOutput: string;
};
export type MemoryClaimSupportReview = {
	reviewer: "same_model_auxiliary";
	originalClaim: string;
	quote: string;
	steps: readonly ClaimSupportStep[];
	result:
		| { kind: "accepted"; claim: string }
		| { kind: "rejected"; reason: "unsupported" | "ambiguous" | "narrowed_claim_not_supported" };
};

export type ClaimSupportRuntime = (message: string, systemContext: string) => Promise<string>;

const REVIEW_CONTEXT = `你是合成用户 Benchmark 的记忆 Claim 辅助审核器。输入只含一条 Claim 和一条来源 Quote。
判断 Quote 是否支持 Claim 的全部关键事实。Quote 字符串存在不等于 Claim 受支持。
supported：Quote 直接支持 Claim 的每个关键事实，且没有额外的时间、数量、地点、原因、承诺或推断。
partially_supported：Quote 只支持 Claim 的一部分；narrowedClaim 必须缩窄为 Quote 直接支持的事实。
unsupported：关键事实没有来源支持。ambiguous：Quote 不能确定支持或反驳。
不要补充外部知识，不要假设 Claim 或 Quote 之外的事实，不要猜测用户预期。
只输出 JSON 对象：{"status":"supported|partially_supported|unsupported|ambiguous","rationale":"简短理由","narrowedClaim":"部分支持时的窄化 Claim"}。narrowedClaim 仅 partially_supported 时输出。`;

/** Uses the configured model as an auxiliary Claim reviewer and rechecks any narrowed claim. */
export async function reviewMemoryClaim(
	claim: string,
	quote: string,
	run: ClaimSupportRuntime,
): Promise<MemoryClaimSupportReview> {
	const steps: ClaimSupportStep[] = [];
	const first = await run(JSON.stringify({ claim, quote }), REVIEW_CONTEXT);
	const firstReview = reviewResultOf(first);
	steps.push({ claim, ...firstReview, rawModelOutput: first });
	if (firstReview.status === "supported") {
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps, result: { kind: "accepted", claim } };
	}
	if (firstReview.status === "unsupported") {
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps, result: { kind: "rejected", reason: "unsupported" } };
	}
	if (firstReview.status === "ambiguous") {
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps, result: { kind: "rejected", reason: "ambiguous" } };
	}
	const narrowedClaim = firstReview.narrowedClaim;
	if (narrowedClaim === undefined || narrowedClaim === claim) {
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps, result: { kind: "rejected", reason: "narrowed_claim_not_supported" } };
	}
	const second = await run(JSON.stringify({ claim: narrowedClaim, quote }), REVIEW_CONTEXT);
	const secondReview = reviewResultOf(second);
	steps.push({ claim: narrowedClaim, ...secondReview, rawModelOutput: second });
	return secondReview.status === "supported"
		? { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps, result: { kind: "accepted", claim: narrowedClaim } }
		: { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps, result: { kind: "rejected", reason: "narrowed_claim_not_supported" } };
}

function reviewResultOf(output: string): Omit<ClaimSupportStep, "claim" | "rawModelOutput"> {
	const normalized = output.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
	const value: unknown = JSON.parse(normalized);
	if (value === null || typeof value !== "object" || !("status" in value) || !("rationale" in value) ||
		typeof value.rationale !== "string" ||
		(value.status !== "supported" && value.status !== "partially_supported" && value.status !== "unsupported" && value.status !== "ambiguous")) {
		throw new Error("invalid_claim_support_review");
	}
	if (value.status === "partially_supported") {
		if (!("narrowedClaim" in value) || typeof value.narrowedClaim !== "string" || value.narrowedClaim.trim() === "") {
			throw new Error("invalid_claim_support_narrowing");
		}
		return { status: value.status, rationale: value.rationale, narrowedClaim: value.narrowedClaim.trim() };
	}
	return { status: value.status, rationale: value.rationale };
}
