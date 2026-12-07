// Defines and validates the fixed real-repository Agent Task suite contract.

import type {
	AgentTaskBenchmarkCase, AgentTaskBenchmarkSuite, BenchmarkSplit, TaskCategory, TaskDifficulty,
} from "./agent-task-evaluator.ts";

export type AgentTaskRepositoryProject = { id: string; revision: string; sourceFingerprint: string };
export type AgentTaskRepositoryCase = AgentTaskBenchmarkCase & { taskFamilyId: string };
export type AgentTaskRepositorySuite = Omit<AgentTaskBenchmarkSuite, "cases"> & {
	origin: "repository_snapshot";
	projects: readonly AgentTaskRepositoryProject[];
	cases: readonly AgentTaskRepositoryCase[];
};
export type RepositorySuiteValidation =
	| { kind: "valid"; suite: AgentTaskRepositorySuite; counts: RepositorySuiteCounts; warnings: readonly string[] }
	| { kind: "invalid"; issues: readonly string[] };
export type RepositorySuiteCounts = {
	projects: Record<string, number>;
	splits: Record<BenchmarkSplit, number>;
	projectSplits: Record<string, Record<BenchmarkSplit, number>>;
	categories: Record<string, number>;
	difficulties: Record<TaskDifficulty, number>;
	projectDifficulties: Record<string, Record<TaskDifficulty, number>>;
	splitDifficulties: Record<BenchmarkSplit, Record<TaskDifficulty, number>>;
	taskFamilies: number;
	matchedTaskFamilies: number;
	projectFamilyUnits: number;
	expectedFacts: number;
	evidenceAnnotations: number;
};

const PROJECT_IDS = ["shortlink-main", "aftersale-flow-agent"] as const;
const CATEGORIES: readonly TaskCategory[] = [
	"single-file-analysis", "cross-module-call-chain", "architecture-analysis", "multi-step-debugging", "long-horizon-recovery",
];
const SPLITS: readonly BenchmarkSplit[] = ["train", "validation", "test"];
const DIFFICULTIES: readonly TaskDifficulty[] = ["basic", "intermediate", "advanced"];
const TASK_KINDS = ["conversation", "java-research", "repo-research", "repo-coding", "calendar"] as const;

/** Validates the repository suite and reports its target coverage warnings. */
export function validateAgentTaskRepositorySuite(value: unknown): RepositorySuiteValidation {
	const issues: string[] = [];
	const root = recordOf(value);
	if (root === undefined) return { kind: "invalid", issues: ["suite_object_required"] };
	if (!nonEmptyText(root.id)) issues.push("suite_id_invalid");
	if (!nonEmptyText(root.version)) issues.push("suite_version_invalid");
	if (root.origin !== "repository_snapshot") issues.push("suite_origin_invalid");
	if (!nonEmptyText(root.description)) issues.push("suite_description_invalid");
	const projects = projectsOf(root.projects, issues);
	const cases = casesOf(root.cases, issues);
	if (projects === undefined || cases === undefined) return { kind: "invalid", issues };
	const counts = countSuite(cases);
	validateCounts(projects, cases, counts, issues);
	validateTaskFamilySplits(cases, issues);
	validatePromptIntegrity(cases, issues);
	if (issues.length > 0) return { kind: "invalid", issues };
	return {
		kind: "valid",
		suite: {
			id: root.id as string,
			version: root.version as string,
			origin: "repository_snapshot",
			description: root.description as string,
			projects,
			cases,
		},
		counts,
		warnings: warningsForCounts(cases.length, counts),
	};
}

function projectsOf(value: unknown, issues: string[]): AgentTaskRepositoryProject[] | undefined {
	if (!Array.isArray(value)) {
		issues.push("projects_array_required");
		return undefined;
	}
	const projects: AgentTaskRepositoryProject[] = [];
	for (const [index, rawProject] of value.entries()) {
		const project = recordOf(rawProject);
		if (project === undefined || !nonEmptyText(project.id) || !isGitRevision(project.revision) ||
			!isSha256(project.sourceFingerprint)) {
			issues.push(`project_metadata_invalid:${index}`);
			continue;
		}
		projects.push({ id: project.id, revision: project.revision.toLowerCase(), sourceFingerprint: project.sourceFingerprint.toLowerCase() });
	}
	if (projects.length !== value.length) return undefined;
	if (projects.length !== PROJECT_IDS.length || PROJECT_IDS.some((id) => !projects.some((project) => project.id === id)) ||
		new Set(projects.map(({ id }) => id)).size !== projects.length) {
		issues.push("project_ids_invalid");
	}
	return projects;
}

function casesOf(value: unknown, issues: string[]): AgentTaskRepositoryCase[] | undefined {
	if (!Array.isArray(value)) {
		issues.push("cases_array_required");
		return undefined;
	}
	const cases: AgentTaskRepositoryCase[] = [];
	for (const [index, rawCase] of value.entries()) {
		const parsed = caseOf(rawCase);
		if (parsed === undefined) issues.push(`case_invalid:${index}`);
		else cases.push(parsed);
	}
	if (cases.length !== value.length) return undefined;
	if (new Set(cases.map(({ id }) => id)).size !== cases.length) issues.push("case_ids_duplicate");
	return cases;
}

function caseOf(value: unknown): AgentTaskRepositoryCase | undefined {
	const task = recordOf(value);
	if (task === undefined || !nonEmptyText(task.id) || !nonEmptyText(task.taskFamilyId) || !nonEmptyText(task.projectId) ||
		!TASK_KINDS.includes(task.taskKind as (typeof TASK_KINDS)[number]) ||
		!CATEGORIES.includes(task.category as TaskCategory) ||
		!DIFFICULTIES.includes(task.difficulty as TaskDifficulty) ||
		!SPLITS.includes(task.split as BenchmarkSplit) || !isGitRevision(task.revision) ||
		!nonEmptyText(task.prompt) || !stringArray(task.constraints) || !factsArray(task.expectedFacts) ||
		!requirementsArray(task.requiredElements) || !score(task.successThreshold)) return undefined;
	return {
		id: task.id,
		taskFamilyId: task.taskFamilyId,
		projectId: task.projectId,
		taskKind: task.taskKind as AgentTaskBenchmarkCase["taskKind"],
		category: task.category as TaskCategory,
		difficulty: task.difficulty as TaskDifficulty,
		split: task.split as BenchmarkSplit,
		revision: task.revision.toLowerCase(),
		prompt: task.prompt,
		constraints: task.constraints,
		expectedFacts: task.expectedFacts,
		requiredElements: task.requiredElements,
		successThreshold: task.successThreshold,
	};
}

function factsArray(value: unknown): value is AgentTaskBenchmarkCase["expectedFacts"] {
	return Array.isArray(value) && value.length > 0 && value.every((rawFact) => {
		const fact = recordOf(rawFact);
		return fact !== undefined && nonEmptyText(fact.id) && nonEmptyStringArray(fact.acceptedPhrases) &&
			Array.isArray(fact.evidence) && fact.evidence.length > 0 && fact.evidence.every((rawEvidence) => {
				const evidence = recordOf(rawEvidence);
				return evidence !== undefined && safeRelativePath(evidence.path) && positiveInteger(evidence.line) &&
					nonEmptyText(evidence.sourceText);
			});
	});
}

function requirementsArray(value: unknown): value is AgentTaskBenchmarkCase["requiredElements"] {
	return Array.isArray(value) && value.length > 0 && value.every((rawRequirement) => {
		const requirement = recordOf(rawRequirement);
		return requirement !== undefined && nonEmptyText(requirement.id) && nonEmptyStringArray(requirement.acceptedPhrases);
	});
}

function validateCounts(
	projects: readonly AgentTaskRepositoryProject[], cases: readonly AgentTaskBenchmarkCase[],
	counts: RepositorySuiteCounts, issues: string[],
): void {
	for (const split of SPLITS) {
		if (counts.splits[split] === 0) issues.push(`required_split_empty:${split}`);
	}
	for (const id of PROJECT_IDS) {
		for (const split of SPLITS) {
			if (counts.projectSplits[id]?.[split] === 0) issues.push(`required_project_split_empty:${id}:${split}`);
		}
	}
	for (const task of cases) {
		const project = projects.find(({ id }) => id === task.projectId);
		if (project === undefined) issues.push(`case_project_unknown:${task.id}`);
		else if (task.revision !== project.revision) issues.push(`case_revision_mismatch:${task.id}`);
	}
}

function validatePromptIntegrity(cases: readonly AgentTaskRepositoryCase[], issues: string[]): void {
	const prompts = new Map<string, string>();
	const projectFamilies = new Map<string, AgentTaskRepositoryCase[]>();
	for (const task of cases) {
		const promptKey = normalizePrompt(task.prompt);
		const previousPrompt = prompts.get(promptKey);
		if (previousPrompt !== undefined) issues.push(`prompt_duplicate:${previousPrompt}:${task.id}`);
		else prompts.set(promptKey, task.id);

		const familyKey = pairKey(task.projectId, task.taskFamilyId);
		const family = projectFamilies.get(familyKey);
		if (family === undefined) projectFamilies.set(familyKey, [task]);
		else family.push(task);
	}
	for (const family of projectFamilies.values()) {
		if (family.some((task) => !sameScoringRule(family[0]!, task))) {
			issues.push(`prompt_variant_scoring_rule_mismatch:${family[0]!.projectId}:${family[0]!.taskFamilyId}`);
		}
	}
}

function validateTaskFamilySplits(cases: readonly AgentTaskRepositoryCase[], issues: string[]): void {
	const familySplits = new Map<string, BenchmarkSplit>();
	for (const task of cases) {
		const familySplit = familySplits.get(task.taskFamilyId);
		if (familySplit !== undefined && familySplit !== task.split) {
			issues.push(`task_family_split_leak:${task.taskFamilyId}`);
		} else {
			familySplits.set(task.taskFamilyId, task.split);
		}
	}
}

function countSuite(cases: readonly AgentTaskRepositoryCase[]): RepositorySuiteCounts {
	const projects: Record<string, number> = Object.fromEntries(PROJECT_IDS.map((id) => [id, 0]));
	const splits: Record<BenchmarkSplit, number> = { train: 0, validation: 0, test: 0 };
	const projectSplits: Record<string, Record<BenchmarkSplit, number>> = Object.fromEntries(
		PROJECT_IDS.map((id) => [id, { train: 0, validation: 0, test: 0 }]),
	);
	const categories: Record<string, number> = Object.fromEntries(CATEGORIES.map((category) => [category, 0]));
	const difficulties: Record<TaskDifficulty, number> = { basic: 0, intermediate: 0, advanced: 0 };
	const projectDifficulties: Record<string, Record<TaskDifficulty, number>> = Object.fromEntries(
		PROJECT_IDS.map((id) => [id, { basic: 0, intermediate: 0, advanced: 0 }]),
	);
	const splitDifficulties: Record<BenchmarkSplit, Record<TaskDifficulty, number>> = {
		train: { basic: 0, intermediate: 0, advanced: 0 },
		validation: { basic: 0, intermediate: 0, advanced: 0 },
		test: { basic: 0, intermediate: 0, advanced: 0 },
	};
	const taskFamilies = new Map<string, Set<string>>();
	const projectFamilyUnits = new Set<string>();
	let expectedFacts = 0;
	let evidenceAnnotations = 0;
	for (const task of cases) {
		projects[task.projectId] = (projects[task.projectId] ?? 0) + 1;
		splits[task.split]++;
		projectSplits[task.projectId] ??= { train: 0, validation: 0, test: 0 };
		projectSplits[task.projectId]![task.split]++;
		categories[task.category] = (categories[task.category] ?? 0) + 1;
		difficulties[task.difficulty]++;
		projectDifficulties[task.projectId] ??= { basic: 0, intermediate: 0, advanced: 0 };
		projectDifficulties[task.projectId]![task.difficulty]++;
		splitDifficulties[task.split][task.difficulty]++;
		projectFamilyUnits.add(pairKey(task.projectId, task.taskFamilyId));
		const familyProjects = taskFamilies.get(task.taskFamilyId);
		if (familyProjects === undefined) taskFamilies.set(task.taskFamilyId, new Set([task.projectId]));
		else familyProjects.add(task.projectId);
		for (const fact of task.expectedFacts) {
			expectedFacts++;
			evidenceAnnotations += fact.evidence.length;
		}
	}
	return {
		projects,
		splits,
		projectSplits,
		categories,
		difficulties,
		projectDifficulties,
		splitDifficulties,
		taskFamilies: taskFamilies.size,
		matchedTaskFamilies: [...taskFamilies.values()].filter((projectsInFamily) => projectsInFamily.size > 1).length,
		projectFamilyUnits: projectFamilyUnits.size,
		expectedFacts,
		evidenceAnnotations,
	};
}

function warningsForCounts(caseCount: number, counts: RepositorySuiteCounts): string[] {
	const warnings: string[] = [];
	if (caseCount !== 100) warnings.push(`target_count_not_met:suite:actual=${caseCount}:target=100`);
	for (const id of PROJECT_IDS) {
		if (counts.projects[id] !== 50) warnings.push(`target_count_not_met:${id}:actual=${counts.projects[id]}:target=50`);
		for (const split of SPLITS) {
			const target = split === "train" ? 30 : 10;
			const actual = counts.projectSplits[id]?.[split] ?? 0;
			if (actual !== target) warnings.push(`target_split_count_not_met:${id}:${split}:actual=${actual}:target=${target}`);
		}
	}
	for (const [category, actual] of Object.entries(counts.categories)) {
		if (actual !== 20) warnings.push(`target_category_count_not_met:${category}:actual=${actual}:target=20`);
	}
	if (counts.matchedTaskFamilies < 25) {
		warnings.push(`target_matched_task_families_not_met:actual=${counts.matchedTaskFamilies}:target=25`);
	}
	if (counts.projectFamilyUnits < 50) {
		warnings.push(`target_project_family_units_not_met:actual=${counts.projectFamilyUnits}:target=50`);
	}
	if (caseCount > 0) {
		for (const difficulty of DIFFICULTIES) {
			const actual = counts.difficulties[difficulty];
			if (actual === 0) warnings.push(`target_difficulty_level_missing:${difficulty}:actual=0:target_min=1`);
			if (actual / caseCount > 0.75) {
				warnings.push(`target_difficulty_distribution_concentrated:${difficulty}:actual=${Math.round(actual / caseCount * 100)}%:target_max=75%`);
			}
		}
	}
	return warnings;
}

function pairKey(projectId: string, taskFamilyId: string): string {
	return projectId.length + ":" + projectId + taskFamilyId.length + ":" + taskFamilyId;
}

function normalizePrompt(prompt: string): string {
	return prompt.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function sameScoringRule(left: AgentTaskRepositoryCase, right: AgentTaskRepositoryCase): boolean {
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

function sameTextArray(left: readonly string[], right: readonly string[]): boolean {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: undefined;
}

function nonEmptyText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

function stringArray(value: unknown): value is readonly string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function nonEmptyStringArray(value: unknown): value is readonly [string, ...string[]] {
	return Array.isArray(value) && value.length > 0 && value.every((item) => nonEmptyText(item));
}

function safeRelativePath(value: unknown): value is string {
	return nonEmptyText(value) && !value.includes("\\") && !value.startsWith("/") &&
		!value.split("/").some((part) => part === "" || part === "." || part === "..");
}

function positiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function score(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function isGitRevision(value: unknown): value is string {
	return typeof value === "string" && /^[a-f\d]{40}$/i.test(value);
}

function isSha256(value: unknown): value is string {
	return typeof value === "string" && /^[a-f\d]{64}$/i.test(value);
}
