// Reviews memory claims against their cited Quote for the synthetic-user benchmark.

export type ClaimSupportStatus = "supported" | "partially_supported" | "unsupported" | "ambiguous";
export type ClaimSupportStep = {
	claim: string;
	status: ClaimSupportStatus;
	rationale?: string;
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
		| { kind: "rejected"; reason: "unsupported" | "narrowed_claim_not_supported" }
		| { kind: "pending"; claim: string; reason: "ambiguous" | "invalid_review_output" };
};

export type ClaimSupportRuntime = (message: string, systemContext: string) => Promise<string>;

const REVIEW_CONTEXT = `你是合成用户 Benchmark 的记忆 Claim 辅助审核器。输入只含一条 Claim 和一条来源 Quote。
判断 Quote 是否支持 Claim 的全部关键事实。Quote 字符串存在不等于 Claim 受支持。
supported：Quote 直接支持 Claim 的每个关键事实，且没有额外的时间、数量、地点、原因、承诺或推断。
partially_supported：Quote 只支持 Claim 的一部分；narrowedClaim 必须缩窄为 Quote 直接支持的事实。
unsupported：关键事实没有来源支持。ambiguous：Quote 不能确定支持或反驳。
不要补充外部知识，不要假设 Claim 或 Quote 之外的事实，不要猜测用户预期。
只输出一个可解析的 JSON 对象，不要 Markdown 代码围栏、解释或 rationale。
supported、unsupported、ambiguous 仅输出 {"status":"supported|unsupported|ambiguous"}。
partially_supported 输出 {"status":"partially_supported","narrowedClaim":"仅由 Quote 支持的窄化 Claim"}。
JSON 字符串必须按 JSON 规则转义；不要在字符串中用双引号包裹引文。`;

/** Uses the configured model as an auxiliary Claim reviewer and rechecks any narrowed claim. */
export async function reviewMemoryClaim(
	claim: string,
	quote: string,
	run: ClaimSupportRuntime,
): Promise<MemoryClaimSupportReview> {
	const steps: ClaimSupportStep[] = [];
	const first = await run(JSON.stringify({ claim, quote }), REVIEW_CONTEXT);
	const firstResult = reviewResultOf(first);
	if (firstResult.kind === "invalid") {
		steps.push({ claim, status: "ambiguous", rationale: "模型审核输出无法解析，待人工复核。", rawModelOutput: first });
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps,
			result: { kind: "pending", claim, reason: "invalid_review_output" } };
	}
	const firstReview = firstResult.review;
	steps.push({ claim, ...firstReview, rawModelOutput: first });
	if (firstReview.status === "supported") {
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps, result: { kind: "accepted", claim } };
	}
	if (firstReview.status === "unsupported") {
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps, result: { kind: "rejected", reason: "unsupported" } };
	}
	if (firstReview.status === "ambiguous") {
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps,
			result: { kind: "pending", claim, reason: "ambiguous" } };
	}
	const narrowedClaim = firstReview.narrowedClaim;
	if (narrowedClaim === undefined || narrowedClaim === claim) {
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps,
			result: { kind: "pending", claim, reason: "ambiguous" } };
	}
	const second = await run(JSON.stringify({ claim: narrowedClaim, quote }), REVIEW_CONTEXT);
	const secondResult = reviewResultOf(second);
	if (secondResult.kind === "invalid") {
		steps.push({ claim: narrowedClaim, status: "ambiguous", rationale: "缩窄后的 Claim 审核输出无法解析，待人工复核。", rawModelOutput: second });
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps,
			result: { kind: "pending", claim: narrowedClaim, reason: "invalid_review_output" } };
	}
	const secondReview = secondResult.review;
	steps.push({ claim: narrowedClaim, ...secondReview, rawModelOutput: second });
	if (secondReview.status === "supported") {
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps, result: { kind: "accepted", claim: narrowedClaim } };
	}
	if (secondReview.status === "unsupported") {
		return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps,
			result: { kind: "rejected", reason: "narrowed_claim_not_supported" } };
	}
	return { reviewer: "same_model_auxiliary", originalClaim: claim, quote, steps,
		result: { kind: "pending", claim: narrowedClaim, reason: "ambiguous" } };
}

type ClaimSupportParse =
	| { kind: "valid"; review: Omit<ClaimSupportStep, "claim" | "rawModelOutput"> }
	| { kind: "invalid" };

function reviewResultOf(output: string): ClaimSupportParse {
	const normalized = output.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
	let value: unknown;
	try {
		value = JSON.parse(normalized);
	} catch {
		return { kind: "invalid" };
	}
	if (value === null || typeof value !== "object" || !("status" in value) ||
		(value.status !== "supported" && value.status !== "partially_supported" && value.status !== "unsupported" && value.status !== "ambiguous")) {
		return { kind: "invalid" };
	}
	if ("rationale" in value && typeof value.rationale !== "string") return { kind: "invalid" };
	const rationale = "rationale" in value ? value.rationale : undefined;
	if (value.status === "partially_supported") {
		if (!("narrowedClaim" in value) || typeof value.narrowedClaim !== "string" || value.narrowedClaim.trim() === "") {
			return { kind: "invalid" };
		}
		return { kind: "valid", review: {
			status: value.status,
			...(rationale === undefined ? {} : { rationale }),
			narrowedClaim: value.narrowedClaim.trim(),
		} };
	}
	return { kind: "valid", review: { status: value.status, ...(rationale === undefined ? {} : { rationale }) } };
}
