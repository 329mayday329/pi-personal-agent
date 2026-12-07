// Audits benchmark evidence reviews, task-family grouping, and prompt similarity.

import type { AgentTaskBenchmarkCase, BenchmarkSplit } from "./agent-task-evaluator.ts";
import type { AgentTaskRepositoryCase, AgentTaskRepositorySuite } from "./agent-task-benchmark-config.ts";

export type EvidenceKind = "implementation" | "test" | "documentation";
export type EvidenceReviewStatus = "pending" | "verified" | "rejected";
export type EvidenceSupportAssessment = "supports" | "insufficient" | "contradicts";

export type EvidenceReviewRecord = {
	projectId: string;
	taskFamilyId: string;
	factId: string;
	factText: string;
	acceptedPhrases: readonly string[];
	evidenceId: string;
	path: string;
	line: number;
	sourceText: string;
	evidenceKind: EvidenceKind;
	status: EvidenceReviewStatus;
	supportAssessment: EvidenceSupportAssessment;
	reviewNote: string;
	relatedCaseIds: readonly string[];
};

export type EvidenceReviewManifest = {
	suiteId: string;
	suiteVersion: string;
	reviewMethod: string;
	testSplitFrozen: boolean;
	records: readonly EvidenceReviewRecord[];
};

export type EvidenceReviewAudit =
	| {
			kind: "valid";
			testSplitStatus: "frozen" | "eligible" | "blocked";
			counts: {
				expectedRecords: number;
				verified: number;
				pending: number;
				rejected: number;
				testExpectedRecords: number;
				testVerifiedRecords: number;
				byKind: Record<EvidenceKind, number>;
			};
	  }
	| { kind: "invalid"; issues: readonly string[] };

export type SimilarityPair = {
	caseIds: readonly [string, string];
	taskFamilyIds: readonly [string, string];
	splits: readonly [BenchmarkSplit, BenchmarkSplit];
	promptNgramJaccard: number;
	factPhraseJaccard: number;
	sharedEvidenceAnchors: number;
	sameTaskFamily: boolean;
	crossSplit: boolean;
};

export type TaskDistributionCell = {
	promptCount: number;
	projectFamilyUnitCount: number;
	uniqueScoringRuleCount: number;
};

export type AgentTaskTaskDistribution = {
	overall: TaskDistributionCell & { matchedTaskFamilyCount: number };
	bySplit: Record<BenchmarkSplit, TaskDistributionCell & { matchedTaskFamilyCount: number }>;
	byProject: Record<string, TaskDistributionCell>;
	byProjectSplit: Record<string, Record<BenchmarkSplit, TaskDistributionCell>>;
	byCategoryProjectSplit: Record<string, Record<string, Record<BenchmarkSplit, TaskDistributionCell>>>;
};

export type AgentTaskSimilarityReport = {
	algorithm: {
		promptCore: string;
		characterNgramSize: number;
		nearPromptThreshold: number;
		exactPromptDuplicatesAreHardFailure: true;
		taskFamilySplitLeaksAreHardFailure: true;
	};
	promptCount: number;
	uniqueScoringRuleCount: number;
	taskFamilyCount: number;
	projectFamilyUnitCount: number;
	familyCountsBySplit: Record<BenchmarkSplit, number>;
	familiesByCategory: Record<string, number>;
	distribution: AgentTaskTaskDistribution;
	promptVariantGroups: number;
	promptVariantPairs: number;
	inconsistentPromptVariantRuleGroups: number;
	crossProjectTaskFamilies: number;
	crossProjectCorrespondingPromptPairs: number;
	allCrossProjectCasePairsWithinFamilies: number;
	exactPromptDuplicatePairs: readonly SimilarityPair[];
	nearPromptPairCount: number;
	crossSplitSimilarityAlertCount: number;
	crossSplitSimilarityAlerts: readonly SimilarityPair[];
	topNearPromptPairs: readonly SimilarityPair[];
	taskFamilies: readonly {
		taskFamilyId: string;
		split: BenchmarkSplit;
		caseCount: number;
		projects: readonly string[];
		categories: readonly string[];
	}[];
	hardFailures: readonly string[];
};

const EVIDENCE_KINDS: readonly EvidenceKind[] = ["implementation", "test", "documentation"];
const REVIEW_STATUSES: readonly EvidenceReviewStatus[] = ["pending", "verified", "rejected"];
const SUPPORT_ASSESSMENTS: readonly EvidenceSupportAssessment[] = ["supports", "insufficient", "contradicts"];
const NEAR_PROMPT_THRESHOLD = 0.3;
const CHARACTER_NGRAM_SIZE = 3;
const TASK_CATEGORIES = [
	"single-file-analysis", "cross-module-call-chain", "architecture-analysis", "multi-step-debugging", "long-horizon-recovery",
] as const;

/** Builds one review row for each unique fact and evidence anchor in the suite. */
export function createEvidenceReviewRows(suite: AgentTaskRepositorySuite): EvidenceReviewRecord[] {
	const groups = casesByProjectAndFamily(suite.cases);
	const records = new Map<string, { record: Omit<EvidenceReviewRecord, "relatedCaseIds">; relatedCaseIds: Set<string> }>();
	for (const group of groups.values()) {
		const evidenceNumbers = new Map<string, number>();
		for (const task of group) {
			for (const fact of task.expectedFacts) {
				for (const evidence of fact.evidence) {
					const identity = evidenceKey(task.projectId, task.taskFamilyId, fact.id, fact.acceptedPhrases[0]!, fact.acceptedPhrases, evidence.path, evidence.line, evidence.sourceText);
					const existing = records.get(identity);
					if (existing !== undefined) {
						existing.relatedCaseIds.add(task.id);
						continue;
					}
					const factIdentity = pairKey(task.projectId, task.taskFamilyId) + token([fact.id]);
					const evidenceNumber = (evidenceNumbers.get(factIdentity) ?? 0) + 1;
					evidenceNumbers.set(factIdentity, evidenceNumber);
					records.set(identity, {
						record: {
							projectId: task.projectId,
							taskFamilyId: task.taskFamilyId,
							factId: fact.id,
							factText: fact.acceptedPhrases[0]!,
							acceptedPhrases: [...fact.acceptedPhrases],
							evidenceId: fact.id + "-e" + evidenceNumber,
							path: evidence.path,
							line: evidence.line,
							sourceText: evidence.sourceText,
							evidenceKind: classifyEvidenceKind(evidence.path, evidence.sourceText),
							status: "pending",
							supportAssessment: "insufficient",
							reviewNote: "",
						},
						relatedCaseIds: new Set([task.id]),
					});
				}
			}
		}
	}
	return [...records.values()].map(({ record, relatedCaseIds }) => ({
		...record,
		relatedCaseIds: [...relatedCaseIds],
	}));
}

/** Checks evidence review completeness and prevents contradictory evidence from freezing Test. */
export function auditEvidenceReview(suite: AgentTaskRepositorySuite, value: unknown): EvidenceReviewAudit {
	const manifest = recordOf(value);
	if (manifest === undefined) return { kind: "invalid", issues: ["review_manifest_object_required"] };
	const issues: string[] = [];
	if (manifest.suiteId !== suite.id) issues.push("review_suite_id_mismatch");
	if (manifest.suiteVersion !== suite.version) issues.push("review_suite_version_mismatch");
	if (!nonEmptyText(manifest.reviewMethod)) issues.push("review_method_required");
	if (typeof manifest.testSplitFrozen !== "boolean") issues.push("test_split_frozen_boolean_required");
	if (!Array.isArray(manifest.records)) return { kind: "invalid", issues: [...issues, "review_records_array_required"] };

	const expected = createEvidenceReviewRows(suite);
	const expectedByKey = new Map(expected.map((record) => [reviewRecordKey(record), record]));
	const actualByKey = new Map<string, EvidenceReviewRecord>();
	for (const rawRecord of manifest.records) {
		const record = reviewRecordOf(rawRecord);
		if (record === undefined) {
			issues.push("review_record_invalid");
			continue;
		}
		const key = reviewRecordKey(record);
		if (actualByKey.has(key)) {
			issues.push("review_record_duplicate:" + record.projectId + ":" + record.taskFamilyId + ":" + record.factId);
			continue;
		}
		actualByKey.set(key, record);
		const expectedRecord = expectedByKey.get(key);
		if (expectedRecord === undefined) {
			issues.push("review_record_unexpected:" + record.projectId + ":" + record.taskFamilyId + ":" + record.factId);
			continue;
		}
		if (!sameTextArray(record.relatedCaseIds, expectedRecord.relatedCaseIds)) {
			issues.push("review_case_mapping_mismatch:" + record.factId);
		}
		if (record.factText !== expectedRecord.factText || !sameTextArray(record.acceptedPhrases, expectedRecord.acceptedPhrases)) {
			issues.push("review_fact_text_mismatch:" + record.factId);
		}
		if (record.evidenceId !== expectedRecord.evidenceId) {
			issues.push("review_evidence_id_mismatch:" + record.factId);
		}
		if (record.evidenceKind !== expectedRecord.evidenceKind) {
			issues.push("review_evidence_kind_mismatch:" + record.factId);
		}
		if (record.status === "verified" && record.supportAssessment !== "supports") {
			issues.push("verified_evidence_not_supported:" + record.factId);
		}
		if (record.status === "verified" && !nonEmptyText(record.reviewNote)) {
			issues.push("verified_evidence_review_note_required:" + record.factId);
		}
		if (record.status === "verified" && !specificReviewNote(record)) {
			issues.push("verified_evidence_review_note_not_specific:" + record.factId);
		}
		if (record.status === "rejected" && record.supportAssessment === "supports") {
			issues.push("rejected_evidence_marked_supported:" + record.factId);
		}
	}
	for (const expectedRecord of expected) {
		if (!actualByKey.has(reviewRecordKey(expectedRecord))) {
			issues.push("review_record_missing:" + expectedRecord.projectId + ":" + expectedRecord.taskFamilyId + ":" + expectedRecord.factId);
		}
	}

	const counts = countEvidenceReviews(suite, expected, actualByKey);
	const testSplitStatus = counts.testVerifiedRecords === counts.testExpectedRecords
		? manifest.testSplitFrozen === true ? "frozen" : "eligible"
		: "blocked";
	if (manifest.testSplitFrozen === true && testSplitStatus !== "frozen") issues.push("test_split_cannot_freeze_with_unverified_evidence");
	return issues.length > 0 ? { kind: "invalid", issues } : { kind: "valid", testSplitStatus, counts };
}

/** Produces similarity and task-family leakage diagnostics without deleting candidate pairs. */
export function analyzeAgentTaskSimilarity(suite: AgentTaskRepositorySuite): AgentTaskSimilarityReport {
	const familyGroups = casesByFamily(suite.cases);
	const familyCountsBySplit: Record<BenchmarkSplit, number> = { train: 0, validation: 0, test: 0 };
	const familiesByCategory: Record<string, number> = {};
	const taskFamilies: AgentTaskSimilarityReport["taskFamilies"][number][] = [];
	const hardFailures: string[] = [];
	for (const [taskFamilyId, group] of familyGroups) {
		const split = group[0]!.split;
		const splits = new Set(group.map(({ split: itemSplit }) => itemSplit));
		if (splits.size !== 1) hardFailures.push("task_family_split_leak:" + taskFamilyId);
		if (new Set(group.map(({ category }) => category)).size !== 1) hardFailures.push("task_family_category_mismatch:" + taskFamilyId);
		familyCountsBySplit[split]++;
		const categories = uniqueSorted(group.map(({ category }) => category));
		for (const category of categories) familiesByCategory[category] = (familiesByCategory[category] ?? 0) + 1;
		taskFamilies.push({
			taskFamilyId,
			split,
			caseCount: group.length,
			projects: uniqueSorted(group.map(({ projectId }) => projectId)),
			categories,
		});
	}

	const exactPromptDuplicates: SimilarityPair[] = [];
	const nearPairs: SimilarityPair[] = [];
	const crossSplitAlerts: SimilarityPair[] = [];
	for (let leftIndex = 0; leftIndex < suite.cases.length; leftIndex++) {
		const left = suite.cases[leftIndex]!;
		for (let rightIndex = leftIndex + 1; rightIndex < suite.cases.length; rightIndex++) {
			const right = suite.cases[rightIndex]!;
			const exactPrompt = normalizePrompt(left.prompt) === normalizePrompt(right.prompt);
			const pair = makeSimilarityPair(left, right);
			if (exactPrompt) exactPromptDuplicates.push(pair);
			if (pair.promptNgramJaccard >= NEAR_PROMPT_THRESHOLD) nearPairs.push(pair);
			if (pair.crossSplit && (
				pair.promptNgramJaccard >= NEAR_PROMPT_THRESHOLD ||
				pair.factPhraseJaccard >= 0.5 ||
				pair.sharedEvidenceAnchors >= 3
			)) crossSplitAlerts.push(pair);
		}
	}
	if (exactPromptDuplicates.length > 0) hardFailures.push("exact_prompt_duplicate");

	const projectFamilyGroups = casesByProjectAndFamily(suite.cases);
	const variantGroups = [...projectFamilyGroups.values()].filter((group) => group.length > 1);
	let inconsistentPromptVariantRuleGroups = 0;
	let promptVariantPairs = 0;
	for (const group of variantGroups) {
		promptVariantPairs += group.length * (group.length - 1) / 2;
		if (group.some((task) => !sameScoringRule(group[0]!, task))) {
			inconsistentPromptVariantRuleGroups++;
			hardFailures.push("prompt_variant_scoring_rule_mismatch:" + group[0]!.taskFamilyId);
		}
	}
	const uniqueScoringRuleCount = countUniqueScoringRules(suite.cases);
	const projectFamilyUnitCount = projectFamilyGroups.size;
	const distribution = taskDistribution(suite, familyGroups);
	let crossProjectTaskFamilies = 0;
	let crossProjectCorrespondingPromptPairs = 0;
	let allCrossProjectCasePairsWithinFamilies = 0;
	for (const group of familyGroups.values()) {
		const projects = new Set(group.map(({ projectId }) => projectId));
		if (projects.size < 2) continue;
		crossProjectTaskFamilies++;
		const shortlinkCases = group.filter(({ projectId }) => projectId === "shortlink-main");
		const afterSaleCases = group.filter(({ projectId }) => projectId === "aftersale-flow-agent");
		allCrossProjectCasePairsWithinFamilies += shortlinkCases.length * afterSaleCases.length;
		for (const shortlinkCase of shortlinkCases) {
			const suffix = promptVariantSuffix(shortlinkCase.id);
			if (afterSaleCases.some((caseItem) => promptVariantSuffix(caseItem.id) === suffix)) {
				crossProjectCorrespondingPromptPairs++;
			}
		}
	}

	crossSplitAlerts.sort(compareSimilarityPairs);
	nearPairs.sort(compareSimilarityPairs);
	return {
		algorithm: {
			promptCore: "Strip the repository/file boilerplate and compare the task request sentence.",
			characterNgramSize: CHARACTER_NGRAM_SIZE,
			nearPromptThreshold: NEAR_PROMPT_THRESHOLD,
			exactPromptDuplicatesAreHardFailure: true,
			taskFamilySplitLeaksAreHardFailure: true,
		},
		promptCount: suite.cases.length,
		uniqueScoringRuleCount,
		taskFamilyCount: familyGroups.size,
		projectFamilyUnitCount,
		familyCountsBySplit,
		familiesByCategory,
		distribution,
		promptVariantGroups: variantGroups.length,
		promptVariantPairs,
		inconsistentPromptVariantRuleGroups,
		crossProjectTaskFamilies,
		crossProjectCorrespondingPromptPairs,
		allCrossProjectCasePairsWithinFamilies,
		exactPromptDuplicatePairs: exactPromptDuplicates,
		nearPromptPairCount: nearPairs.length,
		crossSplitSimilarityAlertCount: crossSplitAlerts.length,
		crossSplitSimilarityAlerts: crossSplitAlerts,
		topNearPromptPairs: nearPairs.slice(0, 50),
		taskFamilies,
		hardFailures,
	};
}

/** Classifies README and source-comment evidence separately from executable code and tests. */
export function classifyEvidenceKind(sourcePath: string, sourceText: string): EvidenceKind {
	if (/README\.md$/i.test(sourcePath) || /^\s*(?:\/\*\*?|\/\/|#|"""|'''|\*)/.test(sourceText)) return "documentation";
	if (/(^|\/)test(s)?\//i.test(sourcePath) || /\.test\.[a-z]+$/i.test(sourcePath) || /Test\.[a-z]+$/i.test(sourcePath)) return "test";
	return "implementation";
}

function countEvidenceReviews(
	suite: AgentTaskRepositorySuite,
	expected: readonly EvidenceReviewRecord[],
	actual: ReadonlyMap<string, EvidenceReviewRecord>,
): Extract<EvidenceReviewAudit, { kind: "valid" }>["counts"] {
	const byKind: Record<EvidenceKind, number> = { implementation: 0, test: 0, documentation: 0 };
	const testFamilies = new Set(
		suite.cases
			.filter(({ split }) => split === "test")
			.map(({ projectId, taskFamilyId }) => pairKey(projectId, taskFamilyId)),
	);
	let verified = 0;
	let pending = 0;
	let rejected = 0;
	let testExpectedRecords = 0;
	let testVerifiedRecords = 0;
	for (const expectedRecord of expected) {
		byKind[expectedRecord.evidenceKind]++;
		const actualRecord = actual.get(reviewRecordKey(expectedRecord));
		if (actualRecord?.status === "verified" && actualRecord.supportAssessment === "supports") verified++;
		else if (actualRecord?.status === "rejected") rejected++;
		else pending++;
	}
	for (const record of expected) {
		if (testFamilies.has(pairKey(record.projectId, record.taskFamilyId))) {
			testExpectedRecords++;
			const actualRecord = actual.get(reviewRecordKey(record));
			if (actualRecord?.status === "verified" && actualRecord.supportAssessment === "supports") testVerifiedRecords++;
		}
	}
	return { expectedRecords: expected.length, verified, pending, rejected, testExpectedRecords, testVerifiedRecords, byKind };
}

function reviewRecordOf(value: unknown): EvidenceReviewRecord | undefined {
	const record = recordOf(value);
	if (record === undefined || !nonEmptyText(record.projectId) || !nonEmptyText(record.taskFamilyId) ||
		!nonEmptyText(record.factId) || !nonEmptyText(record.factText) || !textArray(record.acceptedPhrases) ||
		!nonEmptyText(record.evidenceId) || !safeRelativePath(record.path) || !positiveInteger(record.line) ||
		!nonEmptyText(record.sourceText) || !EVIDENCE_KINDS.includes(record.evidenceKind as EvidenceKind) ||
		!REVIEW_STATUSES.includes(record.status as EvidenceReviewStatus) ||
		!SUPPORT_ASSESSMENTS.includes(record.supportAssessment as EvidenceSupportAssessment) ||
		typeof record.reviewNote !== "string" || !textArray(record.relatedCaseIds)) return undefined;
	return {
		projectId: record.projectId,
		taskFamilyId: record.taskFamilyId,
		factId: record.factId,
		factText: record.factText,
		acceptedPhrases: record.acceptedPhrases,
		evidenceId: record.evidenceId,
		path: record.path,
		line: record.line,
		sourceText: record.sourceText,
		evidenceKind: record.evidenceKind as EvidenceKind,
		status: record.status as EvidenceReviewStatus,
		supportAssessment: record.supportAssessment as EvidenceSupportAssessment,
		reviewNote: record.reviewNote,
		relatedCaseIds: record.relatedCaseIds,
	};
}

function makeSimilarityPair(left: AgentTaskRepositoryCase, right: AgentTaskRepositoryCase): SimilarityPair {
	return {
		caseIds: [left.id, right.id],
		taskFamilyIds: [left.taskFamilyId, right.taskFamilyId],
		splits: [left.split, right.split],
		promptNgramJaccard: jaccard(characterNgrams(promptCore(left.prompt)), characterNgrams(promptCore(right.prompt))),
		factPhraseJaccard: jaccard(factPhrases(left), factPhrases(right)),
		sharedEvidenceAnchors: sharedEvidenceCount(left, right),
		sameTaskFamily: left.taskFamilyId === right.taskFamilyId,
		crossSplit: left.split !== right.split,
	};
}

function casesByProjectAndFamily(cases: readonly AgentTaskRepositoryCase[]): Map<string, AgentTaskRepositoryCase[]> {
	const groups = new Map<string, AgentTaskRepositoryCase[]>();
	for (const task of cases) {
		const key = pairKey(task.projectId, task.taskFamilyId);
		const group = groups.get(key);
		if (group === undefined) groups.set(key, [task]);
		else group.push(task);
	}
	return groups;
}

function casesByFamily(cases: readonly AgentTaskRepositoryCase[]): Map<string, AgentTaskRepositoryCase[]> {
	const groups = new Map<string, AgentTaskRepositoryCase[]>();
	for (const task of cases) {
		const group = groups.get(task.taskFamilyId);
		if (group === undefined) groups.set(task.taskFamilyId, [task]);
		else group.push(task);
	}
	return groups;
}

function countUniqueScoringRules(tasks: readonly AgentTaskRepositoryCase[]): number {
	const signatures = new Set<string>();
	for (const task of tasks) signatures.add(scoringRuleKey(task));
	return signatures.size;
}

function taskDistribution(
	suite: AgentTaskRepositorySuite,
	familyGroups: ReadonlyMap<string, readonly AgentTaskRepositoryCase[]>,
): AgentTaskTaskDistribution {
	const overall = measureTasks(suite.cases);
	const matchedTaskFamilyCount = countMatchedFamilies(familyGroups.values());
	const bySplit: AgentTaskTaskDistribution["bySplit"] = {
		train: { ...measureTasks(suite.cases.filter(({ split }) => split === "train")), matchedTaskFamilyCount: countMatchedFamiliesForSplit(familyGroups.values(), "train") },
		validation: { ...measureTasks(suite.cases.filter(({ split }) => split === "validation")), matchedTaskFamilyCount: countMatchedFamiliesForSplit(familyGroups.values(), "validation") },
		test: { ...measureTasks(suite.cases.filter(({ split }) => split === "test")), matchedTaskFamilyCount: countMatchedFamiliesForSplit(familyGroups.values(), "test") },
	};
	const byProject: Record<string, TaskDistributionCell> = {};
	const byProjectSplit: AgentTaskTaskDistribution["byProjectSplit"] = {};
	const byCategoryProjectSplit: AgentTaskTaskDistribution["byCategoryProjectSplit"] = {};
	for (const category of TASK_CATEGORIES) byCategoryProjectSplit[category] = {};
	for (const project of suite.projects) {
		const projectCases = suite.cases.filter(({ projectId }) => projectId === project.id);
		byProject[project.id] = measureTasks(projectCases);
		byProjectSplit[project.id] = {
			train: measureTasks(projectCases.filter(({ split }) => split === "train")),
			validation: measureTasks(projectCases.filter(({ split }) => split === "validation")),
			test: measureTasks(projectCases.filter(({ split }) => split === "test")),
		};
		for (const category of TASK_CATEGORIES) {
			const categoryCases = projectCases.filter(({ category: caseCategory }) => caseCategory === category);
			byCategoryProjectSplit[category]![project.id] = {
				train: measureTasks(categoryCases.filter(({ split }) => split === "train")),
				validation: measureTasks(categoryCases.filter(({ split }) => split === "validation")),
				test: measureTasks(categoryCases.filter(({ split }) => split === "test")),
			};
		}
	}
	return { overall: { ...overall, matchedTaskFamilyCount }, bySplit, byProject, byProjectSplit, byCategoryProjectSplit };
}

function measureTasks(cases: readonly AgentTaskRepositoryCase[]): TaskDistributionCell {
	return {
		promptCount: cases.length,
		projectFamilyUnitCount: new Set(cases.map(({ projectId, taskFamilyId }) => pairKey(projectId, taskFamilyId))).size,
		uniqueScoringRuleCount: countUniqueScoringRules(cases),
	};
}

function countMatchedFamilies(groups: Iterable<readonly AgentTaskRepositoryCase[]>): number {
	return [...groups].filter((group) => new Set(group.map(({ projectId }) => projectId)).size > 1).length;
}

function countMatchedFamiliesForSplit(
	groups: Iterable<readonly AgentTaskRepositoryCase[]>,
	split: BenchmarkSplit,
): number {
	return [...groups].filter((group) => group[0]!.split === split &&
		new Set(group.map(({ projectId }) => projectId)).size > 1).length;
}

function scoringRuleKey(task: AgentTaskBenchmarkCase): string {
	const fields: string[] = ["successThreshold", String(task.successThreshold)];
	for (const fact of task.expectedFacts) fields.push("fact", fact.id, String(fact.acceptedPhrases.length), ...fact.acceptedPhrases);
	for (const requirement of task.requiredElements) fields.push("requirement", requirement.id, String(requirement.acceptedPhrases.length), ...requirement.acceptedPhrases);
	return token(fields);
}

function sameScoringRule(left: AgentTaskBenchmarkCase, right: AgentTaskBenchmarkCase): boolean {
	return left.successThreshold === right.successThreshold &&
		left.expectedFacts.length === right.expectedFacts.length &&
		left.expectedFacts.every((fact, index) => {
			const candidate = right.expectedFacts[index];
			return candidate !== undefined && fact.id === candidate.id &&
				sameTextArray(fact.acceptedPhrases, candidate.acceptedPhrases);
		}) &&
		left.requiredElements.length === right.requiredElements.length &&
		left.requiredElements.every((requirement, index) => {
			const candidate = right.requiredElements[index];
			return candidate !== undefined && requirement.id === candidate.id &&
				sameTextArray(requirement.acceptedPhrases, candidate.acceptedPhrases);
		});
}

function factPhrases(task: AgentTaskBenchmarkCase): Set<string> {
	return new Set(task.expectedFacts.flatMap(({ acceptedPhrases }) => acceptedPhrases.map(normalizePrompt)));
}

function sharedEvidenceCount(left: AgentTaskBenchmarkCase, right: AgentTaskBenchmarkCase): number {
	const rightEvidence = new Set(right.expectedFacts.flatMap((fact) => fact.evidence.map(({ path, line }) => token([path, String(line)]))));
	const leftEvidence = new Set(left.expectedFacts.flatMap((fact) => fact.evidence.map(({ path, line }) => token([path, String(line)]))));
	let count = 0;
	for (const anchor of leftEvidence) if (rightEvidence.has(anchor)) count++;
	return count;
}

function promptCore(prompt: string): string {
	return normalizePrompt(prompt
		.replace(/^基于[^，]+，/, "")
		.replace(/^根据[^，]+，/, "")
		.split("。重点检查文件：")[0]!
		.split("。请按")[0]!);
}

function normalizePrompt(value: string): string {
	return value.normalize("NFKC").toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function characterNgrams(value: string): Set<string> {
	const grams = new Set<string>();
	if (value.length <= CHARACTER_NGRAM_SIZE) {
		if (value.length > 0) grams.add(value);
		return grams;
	}
	for (let index = 0; index <= value.length - CHARACTER_NGRAM_SIZE; index++) {
		grams.add(value.slice(index, index + CHARACTER_NGRAM_SIZE));
	}
	return grams;
}

function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
	if (left.size === 0 && right.size === 0) return 1;
	let intersection = 0;
	for (const value of left) if (right.has(value)) intersection++;
	return intersection / (left.size + right.size - intersection);
}

function reviewRecordKey(record: Pick<EvidenceReviewRecord,
	"projectId" | "taskFamilyId" | "factId" | "factText" | "acceptedPhrases" | "path" | "line" | "sourceText">): string {
	return evidenceKey(
		record.projectId,
		record.taskFamilyId,
		record.factId,
		record.factText,
		record.acceptedPhrases,
		record.path,
		record.line,
		record.sourceText,
	);
}

function specificReviewNote(record: EvidenceReviewRecord): boolean {
	return record.reviewNote.includes(`第${record.line}行`) &&
		record.reviewNote.includes(record.sourceText.trim()) &&
		record.reviewNote.includes(record.factText);
}

function evidenceKey(
	projectId: string,
	taskFamilyId: string,
	factId: string,
	factText: string,
	acceptedPhrases: readonly string[],
	sourcePath: string,
	line: number,
	sourceText: string,
): string {
	return token([projectId, taskFamilyId, factId, factText, String(acceptedPhrases.length), ...acceptedPhrases, sourcePath, String(line), sourceText]);
}

function pairKey(projectId: string, taskFamilyId: string): string {
	return token([projectId, taskFamilyId]);
}

function token(parts: readonly string[]): string {
	let key = "";
	for (const part of parts) key += part.length + ":" + part;
	return key;
}

function promptVariantSuffix(caseId: string): string {
	return caseId.endsWith("-01") ? "01" : caseId.endsWith("-02") ? "02" : caseId;
}

function compareSimilarityPairs(left: SimilarityPair, right: SimilarityPair): number {
	return right.promptNgramJaccard - left.promptNgramJaccard ||
		right.factPhraseJaccard - left.factPhraseJaccard ||
		right.sharedEvidenceAnchors - left.sharedEvidenceAnchors;
}

function sameTextArray(left: readonly string[], right: readonly string[]): boolean {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}

function uniqueSorted(values: readonly string[]): string[] {
	return [...new Set(values)].sort();
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: undefined;
}

function textArray(value: unknown): value is readonly string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function nonEmptyText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

function safeRelativePath(value: unknown): value is string {
	return nonEmptyText(value) && !value.includes("\\") && !value.startsWith("/") &&
		!value.split("/").some((part) => part === "" || part === "." || part === "..");
}

function positiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
