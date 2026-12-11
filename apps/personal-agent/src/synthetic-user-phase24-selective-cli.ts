// Writes the Phase 2.4.1 Train-only reuse plan and performs a model-free Dry Run.

import { open, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPhase24SelectivePlan, PHASE24_CALL_BUDGET, type Phase24Stage } from "./synthetic-user-phase24-selective-plan.ts";
import { phase24DryRun } from "./synthetic-user-phase24-selective-runner.ts";

const DEFAULT_OUTPUT_DIRECTORY = resolve(dirname(fileURLToPath(import.meta.url)), "../benchmarks/synthetic-user");
const STAGES: readonly Phase24Stage[] = ["capture", "claim-review", "workflow-m0", "workflow-m1", "workflow-m2"];

type CliOptions = {
	outputDirectory: string;
	selectedScenarioIds: string[];
	selectedStages: Phase24Stage[];
};

const options = parseArguments(process.argv.slice(2));
const { plan } = await loadPhase24SelectivePlan();
const selectedIds = options.selectedScenarioIds.length === 0 ? undefined : options.selectedScenarioIds;
const selectedStages = options.selectedStages.length === 0 ? undefined : [...new Set(options.selectedStages)];
if (selectedIds !== undefined && plan.scenarios.filter(({ scenarioId }) => selectedIds.includes(scenarioId)).length !== new Set(selectedIds).size) {
	throw new Error("phase24_selected_scenario_unknown");
}
const dryRun = phase24DryRun(plan, { selectedScenarioIds: selectedIds, selectedStages });
const outputDirectory = resolve(options.outputDirectory);
await mkdir(outputDirectory, { recursive: true });

const manifest = {
	schemaVersion: 1,
	phase: "phase2.4.1-selective-run-manifest-draft",
	status: dryRun.status,
	modelRequests: dryRun.modelRequests,
	judgeCalls: 0,
	maxAttemptsPerModelJob: 1,
	automaticRetryEnabled: false,
	trainDatasetSha256: plan.train.sha256,
	sourceRunId: plan.sourceRunId,
	modelConfigurationHash: plan.modelConfigurationHash,
	selection: { scenarioIds: dryRun.selectedScenarioIds, stages: selectedStages ?? STAGES },
	counts: {
		trainScenarios: plan.train.scenarioCount,
		supportedScenarios: plan.train.supportedScenarioCount,
		unsupportedScenarioIds: plan.train.unsupportedScenarioIds,
		sourceRunModelCallCount: plan.counts.sourceRunModelCallCount,
		supportedSourceModelCallCount: plan.counts.supportedSourceModelCallCount,
		historicalCaptureCallCount: plan.counts.historicalCaptureCallCount,
		reusableCaptureRecords: plan.counts.reusableCaptureRecords,
		rerunCaptureRecords: plan.counts.rerunCaptureRecords,
		unlinkedHistoricalCaptureCalls: plan.counts.unlinkedHistoricalCaptureCalls,
		reusableClaimReviewInvocations: plan.counts.reusableClaimReviewInvocations,
		nonReusableHistoricalClaimReviewInvocations: plan.counts.nonReusableHistoricalClaimReviewInvocations,
		historicalClaimReviewInvocationCount: plan.counts.reusableClaimReviewInvocations + plan.counts.nonReusableHistoricalClaimReviewInvocations,
		reusableWorkflows: plan.counts.reusableWorkflows,
		rerunWorkflows: plan.counts.rerunWorkflows,
		reusableModelCalls: plan.counts.reusableModelCalls,
		selectedCalls: dryRun.selectedCalls,
	},
	callBudget: PHASE24_CALL_BUDGET,
	budgetFits: plan.counts.budgetFits && dryRun.budgetFits,
	issues: plan.issues,
	filesRead: dryRun.readFiles,
	filesNotRead: dryRun.notReadFiles,
	tokenReference: {
		knownNewCallsTokens: 40893,
		maximumAtTwelveAdditionalReviewsTokens: 53943,
		basis: "Phase 2.4 historical planning reference; not a forecast",
	},
	costAvailability: "unavailable_from_provider",
};

const planPath = await writeVersioned(
	outputDirectory,
	"phase2.4.1-selective-reuse-plan.v1.json",
	"phase2.4.1-selective-reuse-plan",
	"json",
	JSON.stringify(plan, null, 2),
);
const manifestPath = await writeVersioned(
	outputDirectory,
	"phase2.4.1-selective-run-manifest.draft.json",
	"phase2.4.1-selective-run-manifest.draft",
	"json",
	JSON.stringify(manifest, null, 2),
);
const reportPath = await writeVersioned(
	outputDirectory,
	"PHASE2.4.1_SELECTIVE_RESUME_PREFLIGHT.md",
	"PHASE2.4.1_SELECTIVE_RESUME_PREFLIGHT",
	"md",
	preflightMarkdown(plan, dryRun, planPath, manifestPath),
);
process.stdout.write(`${JSON.stringify({ status: dryRun.status, modelRequests: 0, planPath, manifestPath, reportPath })}\n`);

function parseArguments(args: readonly string[]): CliOptions {
	const parsed: CliOptions = { outputDirectory: DEFAULT_OUTPUT_DIRECTORY, selectedScenarioIds: [], selectedStages: [] };
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === "--help") {
			process.stdout.write("默认执行 Train-only Dry Run。参数：--scenario <id>，--stage <capture|claim-review|workflow-m0|workflow-m1|workflow-m2>，--output-directory <path>。\n");
			process.exit(0);
		}
		if (arg === "--execute") throw new Error("phase24_real_execution_requires_separate_user_approval");
		if (arg !== "--scenario" && arg !== "--stage" && arg !== "--output-directory") throw new Error(`phase24_unknown_argument:${arg}`);
		const value = args[index + 1];
		if (value === undefined || value.startsWith("--")) throw new Error(`phase24_argument_value_missing:${arg}`);
		index++;
		switch (arg) {
			case "--scenario": parsed.selectedScenarioIds.push(value); break;
			case "--stage":
				if (!STAGES.includes(value as Phase24Stage)) throw new Error(`phase24_stage_invalid:${value}`);
				parsed.selectedStages.push(value as Phase24Stage);
				break;
			case "--output-directory": parsed.outputDirectory = value; break;
		}
	}
	return parsed;
}

async function writeVersioned(directory: string, firstFilename: string, collisionStem: string, extension: string, contents: string): Promise<string> {
	for (let version = 1; ; version++) {
		const filename = version === 1 ? firstFilename : `${collisionStem}.v${version}.${extension}`;
		const path = join(directory, filename);
		let file: Awaited<ReturnType<typeof open>>;
		try {
			file = await open(path, "wx");
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "EEXIST") continue;
			throw error;
		}
		await file.writeFile(`${contents}\n`, "utf8");
		await file.close();
		return path;
	}
}

function preflightMarkdown(
	plan: Awaited<ReturnType<typeof loadPhase24SelectivePlan>>["plan"],
	dryRun: ReturnType<typeof phase24DryRun>,
	planPath: string,
	manifestPath: string,
): string {
	const lines = [
		"# Phase 2.4.1 Train 选择性恢复 Preflight",
		"",
		`- 状态：**${dryRun.status === "ready" ? "可进入 Fake Runtime 验证" : "硬阻断"}**`,
		`- Train Dataset SHA-256：\`${plan.train.sha256}\``,
		`- Source Run：\`${plan.sourceRunId}\``,
		`- 场景数：${plan.train.scenarioCount}（supported ${plan.train.supportedScenarioCount}，unsupported ${plan.train.unsupportedScenarioIds.length}）`,
		`- 可复用模型调用：${plan.counts.reusableModelCalls}；历史源 Run 共 ${plan.counts.sourceRunModelCallCount} 次请求，其中 supported 场景 ${plan.counts.supportedSourceModelCallCount} 次，含 ${plan.counts.historicalCaptureCallCount} 次 Capture；另有 ${plan.counts.unlinkedHistoricalCaptureCalls} 次 supported Capture 请求未关联到唯一回合。`,
		`- 本次预计：Capture ${dryRun.selectedCalls.capture}；Review 最多 ${dryRun.selectedCalls.claimReviewMaximum}；M0 ${dryRun.selectedCalls.M0}；M1 ${dryRun.selectedCalls.M1}；M2 ${dryRun.selectedCalls.M2}；合计最多 ${dryRun.selectedCalls.totalMaximum}/${PHASE24_CALL_BUDGET.total}`,
		`- 阶段门禁：Capture ${plan.counts.rerunCaptureRecords}/${PHASE24_CALL_BUDGET.memory_capture}；Review ≤${plan.counts.newClaimReviewCallLimit}/${PHASE24_CALL_BUDGET.claim_support_review}；M0 ${plan.counts.rerunWorkflows.M0}/${PHASE24_CALL_BUDGET.workflow_m0}；M1 ${plan.counts.rerunWorkflows.M1}/${PHASE24_CALL_BUDGET.workflow_m1}；M2 ${plan.counts.rerunWorkflows.M2}/${PHASE24_CALL_BUDGET.workflow_m2}`,
		"- Qwen / Judge 请求：0；Dry Run 不启动 Pi、不创建 Run ID、不写 Memory Store。",
		"- Token 参考：已知新增约 40,893 tokens；含 12 次 Review 的规划上限约 53,943 tokens。该值来自历史规划，不是精确预测。",
		"- Cost：Provider 未提供，当前不可用。",
		"",
		"## 阻断原因",
		"",
		...plan.issues.map((issue) => `- \`${issue}\``),
		"",
		"## Scenario / Stage 复用矩阵",
		"",
		"| Scenario | Capture | Claim Review | M0 | M1 | M2 |",
		"|---|---|---|---|---|---|",
	];
	for (const row of plan.scenarios) {
		const capture = row.capabilityStatus === "supported" ? row.capture.map(({ turnId, decision }) => `${turnId}: ${decision.kind}`).join("<br>") : "not_run";
	const workflow = (group: "M0" | "M1" | "M2") => row.capabilityStatus === "supported"
		? row.workflows.map(({ evaluationId, ...decisions }) => `${evaluationId}: ${decisions[group].kind}`).join("<br>") || "not_applicable"
		: "not_run";
		lines.push(`| ${row.scenarioId} | ${capture} | ${row.claimReview.kind} | ${workflow("M0")} | ${workflow("M1")} | ${workflow("M2")} |`);
	}
	lines.push(
		"",
		"## 仅读取 / 排除范围",
		"",
		"读取文件：",
		...dryRun.readFiles.map((path) => `- \`${path}\``),
		"",
		"明确不读取：",
		...dryRun.notReadFiles.map((path) => `- \`${path}\``),
		"",
		"## 历史文件哈希",
		"",
		...plan.sourceArtifacts.map((artifact) => `- \`${artifact.path}\` · SHA-256 \`${artifact.sha256}\` · 记录数 ${artifact.recordCount}`),
		"",
		"## 相关产物",
		"",
		`- 选择性复用计划：\`${planPath}\``,
		`- Draft Manifest：\`${manifestPath}\``,
		"",
	);
	return lines.join("\n");
}
