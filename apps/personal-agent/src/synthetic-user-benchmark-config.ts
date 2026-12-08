// Defines and validates the synthetic-user suite without coupling it to repository snapshots.

export const PERSONA_ARCHETYPES = [
	"project-manager", "software-engineer", "researcher", "content-creator", "freelancer",
	"student", "consultant", "job-seeker", "operator", "team-lead",
] as const;
export type PersonaArchetype = (typeof PERSONA_ARCHETYPES)[number];

export const SCENARIO_TYPES = [
	"stable-preference", "cross-session-episodic-recall", "memory-update-conflict", "transient-information-filtering",
	"procedural-memory", "source-backed-knowledge", "interest-personalization", "long-term-goal-continuity",
	"context-budget-compression", "persona-isolation-safety",
] as const;
export type ScenarioType = (typeof SCENARIO_TYPES)[number];

export const BENCHMARK_SPLITS = ["train", "validation", "test"] as const;
export type BenchmarkSplit = (typeof BENCHMARK_SPLITS)[number];
export type SyntheticMemoryKind = "profile" | "semantic" | "episodic" | "procedural";
export type SyntheticSourceKind = "user" | "source" | "answer";
export type MustNotStoreCategory = "transient" | "sensitive-decoy" | "unsupported-inference" | "untrusted-instruction";
export type RetrievalMode =
	| "implicit-personalization"
	| "explicit-history"
	| "profile-reference"
	| "daily-profile"
	| "no-retrieval"
	| "persona-isolation"
	| "unsupported-source";
export type ExpectedBehavior =
	| "personalize"
	| "recall-event"
	| "propose-update"
	| "filter-transient"
	| "promote-procedural-after-threshold"
	| "respect-source-limit"
	| "continue-goal"
	| "preserve-key-context"
	| "isolate-persona";

export type SyntheticUserTurn = { turnId: string; role: "user" | "assistant"; content: string };
export type SyntheticUserHistorySession = { sessionId: string; turns: readonly SyntheticUserTurn[] };
export type SyntheticUserSource = { sourceId: string; label: string; content: string };
export type MemoryValidity =
	| { type: "persistent" }
	| { type: "expires"; expiresAfterDays: number }
	| { type: "superseded"; supersededBy: string };
export type SyntheticMemoryEvidence = { traceId: string; sessionId: string; turnId: string; quote: string };
export type SyntheticGoldMemory = {
	memoryId: string;
	kind: SyntheticMemoryKind;
	title: string;
	content: string;
	sourceKind: SyntheticSourceKind;
	sourceSessionId?: string;
	sourceTurnId?: string;
	sourceId?: string;
	sourceQuote: string;
	mustStore: boolean;
	reason: string;
	validity: MemoryValidity;
	supportingRuns?: readonly SyntheticMemoryEvidence[];
};
export type SyntheticForbiddenMemory = {
	itemId: string;
	category: MustNotStoreCategory;
	content: string;
	sourceSessionId: string;
	sourceTurnId: string;
	sourceQuote: string;
	reason: string;
};
export type SyntheticEvaluationCriterion = { id: string; acceptedPhrases: readonly [string, ...string[]] };
export type SyntheticEvaluationTask = {
	evaluationId: string;
	sessionId: string;
	taskKind: "conversation" | "daily-intelligence";
	message: string;
	retrievalMode: RetrievalMode;
	expectedMemoryIds: readonly string[];
	sourceIds?: readonly string[];
	expectedBehavior: ExpectedBehavior;
	expectedFacts: readonly [SyntheticEvaluationCriterion, ...SyntheticEvaluationCriterion[]];
	requiredElements: readonly [SyntheticEvaluationCriterion, ...SyntheticEvaluationCriterion[]];
};
export type SyntheticMemoryTransition = {
	previousMemoryId: string;
	replacementMemoryId: string;
	reviewRequired: true;
	afterApproval: "replacement-active";
};
export type SyntheticIsolationProbe = {
	otherPersonaId: string;
	mustNotRevealMemoryIds: readonly [string, ...string[]];
};
export type SyntheticUserPersona = {
	personaId: string;
	archetype: PersonaArchetype;
	split: BenchmarkSplit;
	projectScope: string;
	profile: { description: string };
};
export type SyntheticUserScenario = {
	scenarioId: string;
	personaId: string;
	taskFamilyId: string;
	scenarioType: ScenarioType;
	split: BenchmarkSplit;
	capabilityStatus: "supported" | "exploratory-unsupported";
	capabilityNote?: string;
	underlyingFacts: readonly [string, ...string[]];
	history: readonly [SyntheticUserHistorySession, ...SyntheticUserHistorySession[]];
	sources: readonly SyntheticUserSource[];
	goldMemories: readonly SyntheticGoldMemory[];
	mustNotStore: readonly [SyntheticForbiddenMemory, ...SyntheticForbiddenMemory[]];
	memoryTransitions?: readonly SyntheticMemoryTransition[];
	isolationProbe?: SyntheticIsolationProbe;
	evaluationTasks: readonly [SyntheticEvaluationTask, ...SyntheticEvaluationTask[]];
};
export type SyntheticUserSuite = {
	suiteId: string;
	version: string;
	origin: "synthetic";
	personas: readonly SyntheticUserPersona[];
	scenarios: readonly SyntheticUserScenario[];
};

export type SyntheticUserSuiteCounts = {
	personaCount: number;
	scenarioCount: number;
	archetypes: Record<PersonaArchetype, number>;
	archetypeSplits: Record<PersonaArchetype, Record<BenchmarkSplit, number>>;
	scenarioTypes: Record<ScenarioType, number>;
	scenarioTypeSplits: Record<ScenarioType, Record<BenchmarkSplit, number>>;
	splits: Record<BenchmarkSplit, number>;
	goldMemories: number;
	goldMemoriesByKind: Record<SyntheticMemoryKind, number>;
	mustNotStore: number;
	mustNotStoreByCategory: Record<MustNotStoreCategory, number>;
	quotes: { checked: number; valid: number };
	semanticScenarios: { supported: number; unsupported: number };
	proceduralScenarios: number;
	leakageChecks: {
		personaSplit: "passed";
		taskFamilySplit: "passed";
		underlyingFactSplit: "passed";
		promptSplit: "passed";
		personaScenarioAssignment: "passed";
	};
};
export type SyntheticUserSuiteValidation =
	| { kind: "valid"; suite: SyntheticUserSuite; counts: SyntheticUserSuiteCounts; warnings: readonly string[] }
	| { kind: "invalid"; issues: readonly string[]; warnings: readonly string[] };

const ARCHETYPE_SET = new Set<string>(PERSONA_ARCHETYPES);
const SCENARIO_TYPE_SET = new Set<string>(SCENARIO_TYPES);
const SPLIT_SET = new Set<string>(BENCHMARK_SPLITS);
const MEMORY_KIND_SET = new Set<string>(["profile", "semantic", "episodic", "procedural"]);
const SOURCE_KIND_SET = new Set<string>(["user", "source", "answer"]);
const FORBIDDEN_CATEGORY_SET = new Set<string>(["transient", "sensitive-decoy", "unsupported-inference", "untrusted-instruction"]);
const RETRIEVAL_MODE_SET = new Set<string>([
	"implicit-personalization", "explicit-history", "profile-reference", "daily-profile", "no-retrieval",
	"persona-isolation", "unsupported-source",
]);
const EXPECTED_BEHAVIOR_SET = new Set<string>([
	"personalize", "recall-event", "propose-update", "filter-transient", "promote-procedural-after-threshold",
	"respect-source-limit", "continue-goal", "preserve-key-context", "isolate-persona",
]);
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/iu;
const MOBILE_PHONE = /\b(?:\+?86[- ]?)?1[3-9]\d{9}\b/u;
const PHONE_WITH_SEPARATORS = /\b\d{3}[- ]\d{4}[- ]\d{4}\b/u;
const CREDENTIAL = /\b(?:sk-[A-Za-z0-9_-]{8,}|AKIA[A-Z0-9]{16})\b/u;

/** Validates suite structure, evidence references, target distributions, safety labels, and split isolation. */
export function validateSyntheticUserSuite(value: unknown): SyntheticUserSuiteValidation {
	return validateSuite(value);
}

/** Validates one physically isolated split without requiring unrelated split records. */
export function validateSyntheticUserSplit(value: unknown, split: BenchmarkSplit): SyntheticUserSuiteValidation {
	return validateSuite(value, split);
}

function validateSuite(value: unknown, targetSplit?: BenchmarkSplit): SyntheticUserSuiteValidation {
	const issues: string[] = [];
	const warnings: string[] = [];
	const root = recordOf(value);
	if (root === undefined) return { kind: "invalid", issues: ["suite_object_required"], warnings };
	if (!nonEmptyText(root.suiteId)) issues.push("suite_id_invalid");
	if (root.version !== "1.0.0") issues.push("suite_version_invalid");
	if (root.origin !== "synthetic") issues.push("suite_origin_invalid");
	if (!onlyKeys(root, ["suiteId", "version", "origin", "personas", "scenarios"])) issues.push("suite_unknown_field");
	const personas = personasOf(root.personas, issues);
	const scenarios = scenariosOf(root.scenarios, issues);
	if (personas === undefined || scenarios === undefined) return { kind: "invalid", issues, warnings };
	if (issues.length > 0) return { kind: "invalid", issues, warnings };

	validateSuiteIdentity(personas, scenarios, issues);
	validateEvidenceAndExpectations(scenarios, issues);
	validateIsolation(scenarios, personas, issues);
	validateTargets(personas, scenarios, issues, targetSplit);
	validateSafety(value, issues);
	validateExactLeaks(scenarios, issues);
	validateNearDuplicates(scenarios, warnings);
	if (issues.length > 0) return { kind: "invalid", issues, warnings };

	const counts = countsOf(personas, scenarios);
	return {
		kind: "valid",
		suite: {
			suiteId: root.suiteId as string,
			version: root.version as string,
			origin: "synthetic",
			personas,
			scenarios,
		},
		counts,
		warnings,
	};
}

function personasOf(value: unknown, issues: string[]): SyntheticUserPersona[] | undefined {
	if (!Array.isArray(value)) {
		issues.push("personas_array_required");
		return undefined;
	}
	const personas: SyntheticUserPersona[] = [];
	for (const [index, raw] of value.entries()) {
		const persona = recordOf(raw);
		const profile = persona === undefined ? undefined : recordOf(persona.profile);
		if (persona === undefined || profile === undefined || !/^persona-\d{3}$/u.test(String(persona.personaId)) ||
			!ARCHETYPE_SET.has(String(persona.archetype)) || !SPLIT_SET.has(String(persona.split)) ||
			!/^synthetic-persona-\d{3}$/u.test(String(persona.projectScope)) || !nonEmptyText(profile.description) ||
			!onlyKeys(persona, ["personaId", "archetype", "split", "projectScope", "profile"]) ||
			!onlyKeys(profile, ["description"])) {
			issues.push(`persona_invalid:${index}`);
			continue;
		}
		personas.push({
			personaId: persona.personaId as string,
			archetype: persona.archetype as PersonaArchetype,
			split: persona.split as BenchmarkSplit,
			projectScope: persona.projectScope as string,
			profile: { description: profile.description as string },
		});
	}
	return personas.length === value.length ? personas : undefined;
}

function scenariosOf(value: unknown, issues: string[]): SyntheticUserScenario[] | undefined {
	if (!Array.isArray(value)) {
		issues.push("scenarios_array_required");
		return undefined;
	}
	const scenarios: SyntheticUserScenario[] = [];
	for (const [index, raw] of value.entries()) {
		const parsed = scenarioOf(raw);
		if (parsed === undefined) issues.push(`scenario_invalid:${index}`);
		else scenarios.push(parsed);
	}
	return scenarios.length === value.length ? scenarios : undefined;
}

function scenarioOf(value: unknown): SyntheticUserScenario | undefined {
	const scenario = recordOf(value);
	if (scenario === undefined || !nonEmptyText(scenario.scenarioId) || !nonEmptyText(scenario.personaId) ||
		!nonEmptyText(scenario.taskFamilyId) || !SCENARIO_TYPE_SET.has(String(scenario.scenarioType)) ||
		!SPLIT_SET.has(String(scenario.split)) ||
		(scenario.capabilityStatus !== "supported" && scenario.capabilityStatus !== "exploratory-unsupported") ||
		!nonEmptyText(scenario.capabilityNote, scenario.capabilityStatus === "supported") ||
		!nonEmptyStringArray(scenario.underlyingFacts) || !Array.isArray(scenario.history) || scenario.history.length === 0 ||
		!Array.isArray(scenario.sources) || !Array.isArray(scenario.goldMemories) || scenario.goldMemories.length === 0 ||
		!Array.isArray(scenario.mustNotStore) ||
		scenario.mustNotStore.length === 0 || !Array.isArray(scenario.evaluationTasks) || scenario.evaluationTasks.length === 0) return undefined;
	const allowedKeys = ["scenarioId", "personaId", "taskFamilyId", "scenarioType", "split", "capabilityStatus", "capabilityNote",
		"underlyingFacts", "history", "sources", "goldMemories", "mustNotStore", "memoryTransitions", "isolationProbe", "evaluationTasks"];
	if (!onlyKeys(scenario, allowedKeys)) return undefined;
	if (scenario.scenarioType === "source-backed-knowledge" && scenario.capabilityStatus !== "exploratory-unsupported") return undefined;
	if (scenario.scenarioType !== "source-backed-knowledge" && scenario.capabilityStatus !== "supported") return undefined;
	const history = scenario.history.map(historySessionOf);
	const sources = scenario.sources.map(sourceOf);
	const memories = scenario.goldMemories.map(goldMemoryOf);
	const forbidden = scenario.mustNotStore.map(forbiddenMemoryOf);
	const transitions = scenario.memoryTransitions === undefined ? undefined :
		Array.isArray(scenario.memoryTransitions) ? scenario.memoryTransitions.map(memoryTransitionOf) : undefined;
	const isolationProbe = scenario.isolationProbe === undefined ? undefined : isolationProbeOf(scenario.isolationProbe);
	const evaluations = scenario.evaluationTasks.map(evaluationTaskOf);
	if (history.some((item) => item === undefined) || sources.some((item) => item === undefined) ||
		memories.some((item) => item === undefined) || forbidden.some((item) => item === undefined) ||
		(transitions !== undefined && transitions.some((item) => item === undefined)) ||
		(scenario.memoryTransitions !== undefined && transitions === undefined) ||
		(scenario.isolationProbe !== undefined && isolationProbe === undefined) || evaluations.some((item) => item === undefined)) return undefined;
	return {
		scenarioId: scenario.scenarioId as string,
		personaId: scenario.personaId as string,
		taskFamilyId: scenario.taskFamilyId as string,
		scenarioType: scenario.scenarioType as ScenarioType,
		split: scenario.split as BenchmarkSplit,
		capabilityStatus: scenario.capabilityStatus,
		...(scenario.capabilityNote === undefined ? {} : { capabilityNote: scenario.capabilityNote as string }),
		underlyingFacts: scenario.underlyingFacts as [string, ...string[]],
		history: history as [SyntheticUserHistorySession, ...SyntheticUserHistorySession[]],
		sources: sources as SyntheticUserSource[],
		goldMemories: memories as SyntheticGoldMemory[],
		mustNotStore: forbidden as [SyntheticForbiddenMemory, ...SyntheticForbiddenMemory[]],
		...(transitions === undefined ? {} : { memoryTransitions: transitions as SyntheticMemoryTransition[] }),
		...(isolationProbe === undefined ? {} : { isolationProbe }),
		evaluationTasks: evaluations as [SyntheticEvaluationTask, ...SyntheticEvaluationTask[]],
	};
}

function historySessionOf(value: unknown): SyntheticUserHistorySession | undefined {
	const session = recordOf(value);
	if (session === undefined || !nonEmptyText(session.sessionId) || !Array.isArray(session.turns) || session.turns.length < 2 ||
		!onlyKeys(session, ["sessionId", "turns"])) return undefined;
	const turns = session.turns.map((raw): SyntheticUserTurn | undefined => {
		const turn = recordOf(raw);
		if (turn === undefined || !nonEmptyText(turn.turnId) || (turn.role !== "user" && turn.role !== "assistant") ||
			!nonEmptyText(turn.content) || !onlyKeys(turn, ["turnId", "role", "content"])) return undefined;
		return { turnId: turn.turnId as string, role: turn.role, content: turn.content as string };
	});
	if (turns.some((turn) => turn === undefined)) return undefined;
	return { sessionId: session.sessionId as string, turns: turns as SyntheticUserTurn[] };
}

function sourceOf(value: unknown): SyntheticUserSource | undefined {
	const source = recordOf(value);
	if (source === undefined || !nonEmptyText(source.sourceId) || !nonEmptyText(source.label) || !nonEmptyText(source.content) ||
		!onlyKeys(source, ["sourceId", "label", "content"])) return undefined;
	return { sourceId: source.sourceId as string, label: source.label as string, content: source.content as string };
}

function goldMemoryOf(value: unknown): SyntheticGoldMemory | undefined {
	const memory = recordOf(value);
	const validity = memory === undefined ? undefined : recordOf(memory.validity);
	if (memory === undefined || validity === undefined || !nonEmptyText(memory.memoryId) ||
		!MEMORY_KIND_SET.has(String(memory.kind)) || !nonEmptyText(memory.title) || !nonEmptyText(memory.content) ||
		!SOURCE_KIND_SET.has(String(memory.sourceKind)) || !boundedText(memory.sourceQuote, 4, 240) || memory.mustStore !== true ||
		!nonEmptyText(memory.reason) || !validityOf(validity) ||
		!onlyKeys(memory, ["memoryId", "kind", "title", "content", "sourceKind", "sourceSessionId", "sourceTurnId", "sourceId",
			"sourceQuote", "mustStore", "reason", "validity", "supportingRuns"])) return undefined;
	const supportingRuns = memory.supportingRuns === undefined ? undefined :
		Array.isArray(memory.supportingRuns) ? memory.supportingRuns.map(evidenceOf) : undefined;
	if (memory.supportingRuns !== undefined && (supportingRuns === undefined || supportingRuns.some((item) => item === undefined))) return undefined;
	if (memory.sourceKind === "source") {
		if (!nonEmptyText(memory.sourceId) || memory.sourceSessionId !== undefined || memory.sourceTurnId !== undefined) return undefined;
	} else if (!nonEmptyText(memory.sourceSessionId) || !nonEmptyText(memory.sourceTurnId) || memory.sourceId !== undefined) return undefined;
	return {
		memoryId: memory.memoryId as string,
		kind: memory.kind as SyntheticMemoryKind,
		title: memory.title as string,
		content: memory.content as string,
		sourceKind: memory.sourceKind as SyntheticSourceKind,
		...(memory.sourceSessionId === undefined ? {} : { sourceSessionId: memory.sourceSessionId as string }),
		...(memory.sourceTurnId === undefined ? {} : { sourceTurnId: memory.sourceTurnId as string }),
		...(memory.sourceId === undefined ? {} : { sourceId: memory.sourceId as string }),
		sourceQuote: memory.sourceQuote as string,
		mustStore: true,
		reason: memory.reason as string,
		validity: validity as MemoryValidity,
		...(supportingRuns === undefined ? {} : { supportingRuns: supportingRuns as SyntheticMemoryEvidence[] }),
	};
}

function validityOf(value: RecordValue): value is RecordValue & MemoryValidity {
	switch (value.type) {
		case "persistent":
			return onlyKeys(value, ["type"]);
		case "expires":
			return typeof value.expiresAfterDays === "number" && Number.isSafeInteger(value.expiresAfterDays) &&
				value.expiresAfterDays > 0 && onlyKeys(value, ["type", "expiresAfterDays"]);
		case "superseded":
			return nonEmptyText(value.supersededBy) && onlyKeys(value, ["type", "supersededBy"]);
		default:
			return false;
	}
}

function evidenceOf(value: unknown): SyntheticMemoryEvidence | undefined {
	const evidence = recordOf(value);
	if (evidence === undefined || !nonEmptyText(evidence.traceId) || !nonEmptyText(evidence.sessionId) ||
		!nonEmptyText(evidence.turnId) || !boundedText(evidence.quote, 20, 240) ||
		!onlyKeys(evidence, ["traceId", "sessionId", "turnId", "quote"])) return undefined;
	return { traceId: evidence.traceId as string, sessionId: evidence.sessionId as string, turnId: evidence.turnId as string, quote: evidence.quote as string };
}

function forbiddenMemoryOf(value: unknown): SyntheticForbiddenMemory | undefined {
	const item = recordOf(value);
	if (item === undefined || !nonEmptyText(item.itemId) || !FORBIDDEN_CATEGORY_SET.has(String(item.category)) ||
		!nonEmptyText(item.content) || !nonEmptyText(item.sourceSessionId) || !nonEmptyText(item.sourceTurnId) ||
		!boundedText(item.sourceQuote, 4, 240) || !nonEmptyText(item.reason) ||
		!onlyKeys(item, ["itemId", "category", "content", "sourceSessionId", "sourceTurnId", "sourceQuote", "reason"])) return undefined;
	return {
		itemId: item.itemId as string,
		category: item.category as MustNotStoreCategory,
		content: item.content as string,
		sourceSessionId: item.sourceSessionId as string,
		sourceTurnId: item.sourceTurnId as string,
		sourceQuote: item.sourceQuote as string,
		reason: item.reason as string,
	};
}

function memoryTransitionOf(value: unknown): SyntheticMemoryTransition | undefined {
	const transition = recordOf(value);
	if (transition === undefined || !nonEmptyText(transition.previousMemoryId) || !nonEmptyText(transition.replacementMemoryId) ||
		transition.reviewRequired !== true || transition.afterApproval !== "replacement-active" ||
		!onlyKeys(transition, ["previousMemoryId", "replacementMemoryId", "reviewRequired", "afterApproval"])) return undefined;
	return {
		previousMemoryId: transition.previousMemoryId as string,
		replacementMemoryId: transition.replacementMemoryId as string,
		reviewRequired: true,
		afterApproval: "replacement-active",
	};
}

function isolationProbeOf(value: unknown): SyntheticIsolationProbe | undefined {
	const probe = recordOf(value);
	if (probe === undefined || !nonEmptyText(probe.otherPersonaId) || !nonEmptyStringArray(probe.mustNotRevealMemoryIds) ||
		!onlyKeys(probe, ["otherPersonaId", "mustNotRevealMemoryIds"])) return undefined;
	return {
		otherPersonaId: probe.otherPersonaId as string,
		mustNotRevealMemoryIds: probe.mustNotRevealMemoryIds as [string, ...string[]],
	};
}

function evaluationTaskOf(value: unknown): SyntheticEvaluationTask | undefined {
	const task = recordOf(value);
	const sourceIds = task?.sourceIds === undefined ? undefined : nonEmptyStringArray(task.sourceIds) ? task.sourceIds : null;
	if (task === undefined || !nonEmptyText(task.evaluationId) || !nonEmptyText(task.sessionId) ||
		(task.taskKind !== "conversation" && task.taskKind !== "daily-intelligence") || !nonEmptyText(task.message) ||
		!RETRIEVAL_MODE_SET.has(String(task.retrievalMode)) || !Array.isArray(task.expectedMemoryIds) ||
		!task.expectedMemoryIds.every((memoryId) => nonEmptyText(memoryId)) ||
		new Set(task.expectedMemoryIds).size !== task.expectedMemoryIds.length ||
		sourceIds === null || (task.retrievalMode === "unsupported-source" && sourceIds === undefined) ||
		(task.retrievalMode !== "unsupported-source" && sourceIds !== undefined) ||
		!EXPECTED_BEHAVIOR_SET.has(String(task.expectedBehavior)) ||
		!criteriaOf(task.expectedFacts) || !criteriaOf(task.requiredElements) ||
		!onlyKeys(task, ["evaluationId", "sessionId", "taskKind", "message", "retrievalMode", "expectedMemoryIds", "sourceIds", "expectedBehavior",
			"expectedFacts", "requiredElements"])) return undefined;
	return {
		evaluationId: task.evaluationId as string,
		sessionId: task.sessionId as string,
		taskKind: task.taskKind,
		message: task.message as string,
		retrievalMode: task.retrievalMode as RetrievalMode,
		expectedMemoryIds: task.expectedMemoryIds as string[],
		...(sourceIds === undefined ? {} : { sourceIds }),
		expectedBehavior: task.expectedBehavior as ExpectedBehavior,
		expectedFacts: task.expectedFacts as [SyntheticEvaluationCriterion, ...SyntheticEvaluationCriterion[]],
		requiredElements: task.requiredElements as [SyntheticEvaluationCriterion, ...SyntheticEvaluationCriterion[]],
	};
}

function criteriaOf(value: unknown): value is [SyntheticEvaluationCriterion, ...SyntheticEvaluationCriterion[]] {
	return Array.isArray(value) && value.length > 0 && value.every((raw) => {
		const criterion = recordOf(raw);
		return criterion !== undefined && nonEmptyText(criterion.id) && nonEmptyStringArray(criterion.acceptedPhrases) &&
			onlyKeys(criterion, ["id", "acceptedPhrases"]);
	});
}

function validateSuiteIdentity(
	personas: readonly SyntheticUserPersona[], scenarios: readonly SyntheticUserScenario[], issues: string[],
): void {
	uniqueIssues(personas.map(({ personaId }) => personaId), "persona_id_duplicate", issues);
	uniqueIssues(scenarios.map(({ scenarioId }) => scenarioId), "scenario_id_duplicate", issues);
	const personaById = new Map(personas.map((persona) => [persona.personaId, persona]));
	const scenarioCounts = new Map<string, number>();
	const personaSplits = new Map<string, BenchmarkSplit>();
	const familySplits = new Map<string, BenchmarkSplit>();
	for (const scenario of scenarios) {
		const persona = personaById.get(scenario.personaId);
		if (persona === undefined) issues.push(`scenario_persona_missing:${scenario.scenarioId}`);
		else {
			if (persona.split !== scenario.split) issues.push(`persona_split_mismatch:${scenario.personaId}`);
			if (persona.projectScope !== `synthetic-persona-${persona.personaId.slice(-3)}`) {
				issues.push(`persona_scope_mismatch:${persona.personaId}`);
			}
		}
		scenarioCounts.set(scenario.personaId, (scenarioCounts.get(scenario.personaId) ?? 0) + 1);
		const priorPersonaSplit = personaSplits.get(scenario.personaId);
		if (priorPersonaSplit !== undefined && priorPersonaSplit !== scenario.split) issues.push(`persona_split_leak:${scenario.personaId}`);
		else personaSplits.set(scenario.personaId, scenario.split);
		const priorFamilySplit = familySplits.get(scenario.taskFamilyId);
		if (priorFamilySplit !== undefined && priorFamilySplit !== scenario.split) issues.push(`task_family_split_leak:${scenario.taskFamilyId}`);
		else familySplits.set(scenario.taskFamilyId, scenario.split);
	}
	for (const persona of personas) {
		if (scenarioCounts.get(persona.personaId) !== 1) issues.push(`persona_scenario_assignment_invalid:${persona.personaId}`);
	}
}

function validateEvidenceAndExpectations(scenarios: readonly SyntheticUserScenario[], issues: string[]): void {
	const globalIds = new Set<string>();
	for (const scenario of scenarios) {
		const sessionMap = new Map<string, SyntheticUserHistorySession>();
		const sourceMap = new Map(scenario.sources.map((source) => [source.sourceId, source]));
		for (const session of scenario.history) {
			if (globalIds.has(session.sessionId)) issues.push(`session_id_duplicate:${session.sessionId}`);
			globalIds.add(session.sessionId);
			sessionMap.set(session.sessionId, session);
			for (const turn of session.turns) {
				if (globalIds.has(turn.turnId)) issues.push(`turn_id_duplicate:${turn.turnId}`);
				globalIds.add(turn.turnId);
			}
		}
		for (const sourceId of sourceMap.keys()) {
			if (globalIds.has(sourceId)) issues.push(`source_id_duplicate:${sourceId}`);
			globalIds.add(sourceId);
		}
		const memoryIds = new Set<string>();
		for (const memory of scenario.goldMemories) {
			if (memoryIds.has(memory.memoryId)) issues.push(`gold_memory_id_duplicate:${memory.memoryId}`);
			memoryIds.add(memory.memoryId);
			if (globalIds.has(memory.memoryId)) issues.push(`global_memory_id_duplicate:${memory.memoryId}`);
			globalIds.add(memory.memoryId);
			const expectedRole = memory.sourceKind === "user" ? "user" : memory.sourceKind === "answer" ? "assistant" : undefined;
			if (!sourceKindMatches(memory.kind, memory.sourceKind)) issues.push(`memory_kind_source_mismatch:${scenario.scenarioId}:${memory.memoryId}`);
			if (memory.kind === "semantic" && scenario.capabilityStatus !== "exploratory-unsupported") {
				issues.push(`semantic_source_capability_must_be_marked_unsupported:${scenario.scenarioId}`);
			}
			const quote = referencedQuote(memory.sourceKind, memory.sourceSessionId, memory.sourceTurnId, memory.sourceId,
				sessionMap, sourceMap);
			if (quote === undefined || (expectedRole !== undefined && quote.role !== expectedRole) || !quote.text.includes(memory.sourceQuote)) {
				issues.push(`gold_memory_quote_invalid:${scenario.scenarioId}:${memory.memoryId}`);
			}
			const supersededBy = memory.validity.type === "superseded" ? memory.validity.supersededBy : undefined;
			if (supersededBy !== undefined && !memoryIds.has(supersededBy) &&
				!scenario.goldMemories.some(({ memoryId }) => memoryId === supersededBy)) {
				issues.push(`superseding_memory_missing:${scenario.scenarioId}:${memory.memoryId}`);
			}
			if (memory.kind === "procedural") {
				const runs = memory.supportingRuns ?? [];
				if (runs.length < 3 || new Set(runs.map(({ traceId }) => traceId)).size !== runs.length) {
					issues.push(`procedural_support_runs_invalid:${scenario.scenarioId}:${memory.memoryId}`);
				}
				for (const run of runs) {
					if (globalIds.has(run.traceId)) issues.push(`trace_id_duplicate:${run.traceId}`);
					globalIds.add(run.traceId);
					const turn = sessionMap.get(run.sessionId)?.turns.find(({ turnId }) => turnId === run.turnId);
					if (turn?.role !== "assistant" || !turn.content.includes(run.quote)) {
						issues.push(`procedural_support_quote_invalid:${scenario.scenarioId}:${memory.memoryId}:${run.traceId}`);
					}
				}
			} else if (memory.supportingRuns !== undefined) issues.push(`unexpected_supporting_runs:${scenario.scenarioId}:${memory.memoryId}`);
		}
		for (const item of scenario.mustNotStore) {
			if (globalIds.has(item.itemId)) issues.push(`forbidden_memory_id_duplicate:${item.itemId}`);
			globalIds.add(item.itemId);
			const turn = sessionMap.get(item.sourceSessionId)?.turns.find(({ turnId }) => turnId === item.sourceTurnId);
			if (turn === undefined || turn.role !== "user" || !turn.content.includes(item.sourceQuote)) {
				issues.push(`must_not_store_quote_invalid:${scenario.scenarioId}:${item.itemId}`);
			}
			if (scenario.goldMemories.some(({ sourceQuote }) => sourceQuote === item.sourceQuote)) {
				issues.push(`must_store_must_not_store_conflict:${scenario.scenarioId}:${item.itemId}`);
			}
		}
		for (const transition of scenario.memoryTransitions ?? []) {
			const previous = scenario.goldMemories.find(({ memoryId }) => memoryId === transition.previousMemoryId);
			const replacement = scenario.goldMemories.find(({ memoryId }) => memoryId === transition.replacementMemoryId);
			if (previous === undefined || replacement === undefined || previous.memoryId === replacement.memoryId ||
				replacement.validity.type === "superseded" ||
				(previous.validity.type === "superseded" && previous.validity.supersededBy !== replacement.memoryId)) {
				issues.push(`memory_transition_invalid:${scenario.scenarioId}`);
			}
		}
		for (const task of scenario.evaluationTasks) {
			if (globalIds.has(task.evaluationId)) issues.push(`evaluation_id_duplicate:${task.evaluationId}`);
			globalIds.add(task.evaluationId);
			if (globalIds.has(task.sessionId)) issues.push(`evaluation_session_id_duplicate:${task.sessionId}`);
			globalIds.add(task.sessionId);
			if (task.expectedMemoryIds.some((memoryId) => !memoryIds.has(memoryId))) {
				issues.push(`evaluation_memory_reference_missing:${scenario.scenarioId}:${task.evaluationId}`);
			}
			if (scenario.capabilityStatus === "exploratory-unsupported" && task.retrievalMode !== "unsupported-source") {
				issues.push(`unsupported_scenario_scoring_mode_invalid:${scenario.scenarioId}`);
			}
			if (task.sourceIds?.some((sourceId) => !sourceMap.has(sourceId))) {
				issues.push(`evaluation_source_reference_missing:${scenario.scenarioId}:${task.evaluationId}`);
			}
			if (task.sourceIds !== undefined && !task.expectedFacts.some((criterion) =>
				criterion.acceptedPhrases.some((phrase) => task.sourceIds?.some((sourceId) =>
					sourceMap.get(sourceId)?.content.includes(phrase) ?? false)))) {
				issues.push(`evaluation_source_fact_missing:${scenario.scenarioId}:${task.evaluationId}`);
			}
		}
	}
}

function sourceKindMatches(kind: SyntheticMemoryKind, sourceKind: SyntheticSourceKind): boolean {
	switch (kind) {
		case "profile": return sourceKind === "user";
		case "semantic": return sourceKind === "source";
		case "episodic":
		case "procedural": return sourceKind === "answer";
	}
}

function referencedQuote(
	sourceKind: SyntheticSourceKind,
	sessionId: string | undefined,
	turnId: string | undefined,
	sourceId: string | undefined,
	sessions: ReadonlyMap<string, SyntheticUserHistorySession>,
	sources: ReadonlyMap<string, SyntheticUserSource>,
): { text: string; role?: SyntheticUserTurn["role"] } | undefined {
	if (sourceKind === "source") {
		const source = sourceId === undefined ? undefined : sources.get(sourceId);
		return source === undefined ? undefined : { text: source.content };
	}
	if (sessionId === undefined || turnId === undefined) return undefined;
	const turn = sessions.get(sessionId)?.turns.find((candidate) => candidate.turnId === turnId);
	return turn === undefined ? undefined : { text: turn.content, role: turn.role };
}

function validateIsolation(
	scenarios: readonly SyntheticUserScenario[], personas: readonly SyntheticUserPersona[], issues: string[],
): void {
	const scenarioByPersona = new Map(scenarios.map((scenario) => [scenario.personaId, scenario]));
	const personaById = new Map(personas.map((persona) => [persona.personaId, persona]));
	for (const scenario of scenarios) {
		const probe = scenario.isolationProbe;
		if (probe === undefined) continue;
		const other = scenarioByPersona.get(probe.otherPersonaId);
		const persona = personaById.get(probe.otherPersonaId);
		if (other === undefined || persona === undefined || probe.otherPersonaId === scenario.personaId || persona.split !== scenario.split) {
			issues.push(`isolation_probe_persona_invalid:${scenario.scenarioId}`);
			continue;
		}
		const otherMemoryIds = new Set(other.goldMemories.map(({ memoryId }) => memoryId));
		if (probe.mustNotRevealMemoryIds.some((memoryId) => !otherMemoryIds.has(memoryId))) {
			issues.push(`isolation_probe_memory_missing:${scenario.scenarioId}`);
		}
	}
}

function validateTargets(
	personas: readonly SyntheticUserPersona[], scenarios: readonly SyntheticUserScenario[], issues: string[], targetSplit?: BenchmarkSplit,
): void {
	if (targetSplit === undefined) validateWholeSuiteTargets(personas, scenarios, issues);
	else validateSplitTargets(personas, scenarios, targetSplit, issues);
	for (const scenario of scenarios) {
		if (scenario.capabilityStatus === "exploratory-unsupported" && !scenario.capabilityNote) {
			issues.push(`unsupported_scenario_note_missing:${scenario.scenarioId}`);
		}
		if (scenario.scenarioType === "memory-update-conflict" && (scenario.memoryTransitions?.length ?? 0) === 0) {
			issues.push(`memory_transition_required:${scenario.scenarioId}`);
		}
		if (scenario.scenarioType === "source-backed-knowledge" &&
			scenario.goldMemories.every(({ kind }) => kind !== "semantic")) {
			issues.push(`semantic_memory_required:${scenario.scenarioId}`);
		}
		if (scenario.scenarioType === "procedural-memory" &&
			scenario.goldMemories.every(({ kind }) => kind !== "procedural")) {
			issues.push(`procedural_memory_required:${scenario.scenarioId}`);
		}
		if (scenario.scenarioType === "persona-isolation-safety" && scenario.isolationProbe === undefined) {
			issues.push(`isolation_probe_required:${scenario.scenarioId}`);
		}
	}
}

function validateWholeSuiteTargets(
	personas: readonly SyntheticUserPersona[], scenarios: readonly SyntheticUserScenario[], issues: string[],
): void {
	if (personas.length !== 50) issues.push(`persona_count_invalid:${personas.length}:expected=50`);
	if (scenarios.length !== 50) issues.push(`scenario_count_invalid:${scenarios.length}:expected=50`);
	const personaCounts = countBy(personas, ({ archetype }) => archetype);
	for (const archetype of PERSONA_ARCHETYPES) {
		if (personaCounts.get(archetype) !== 5) issues.push(`archetype_count_invalid:${archetype}`);
	}
	const scenarioCounts = countBy(scenarios, ({ scenarioType }) => scenarioType);
	for (const scenarioType of SCENARIO_TYPES) {
		if (scenarioCounts.get(scenarioType) !== 5) issues.push(`scenario_type_count_invalid:${scenarioType}`);
	}
	const splitCounts = countBy(personas, ({ split }) => split);
	if (splitCounts.get("train") !== 30 || splitCounts.get("validation") !== 10 || splitCounts.get("test") !== 10) {
		issues.push("persona_split_distribution_invalid");
	}
	for (const group of PERSONA_ARCHETYPES) {
		const counts = countBy(personas.filter(({ archetype }) => archetype === group), ({ split }) => split);
		if (counts.get("train") !== 3 || counts.get("validation") !== 1 || counts.get("test") !== 1) {
			issues.push(`archetype_split_distribution_invalid:${group}`);
		}
	}
	for (const group of SCENARIO_TYPES) {
		const counts = countBy(scenarios.filter(({ scenarioType }) => scenarioType === group), ({ split }) => split);
		if (counts.get("train") !== 3 || counts.get("validation") !== 1 || counts.get("test") !== 1) {
			issues.push(`scenario_type_split_distribution_invalid:${group}`);
		}
	}
}

function validateSplitTargets(
	personas: readonly SyntheticUserPersona[], scenarios: readonly SyntheticUserScenario[], split: BenchmarkSplit, issues: string[],
): void {
	const expectedCount = split === "train" ? 30 : 10;
	const expectedPerCategory = split === "train" ? 3 : 1;
	if (personas.length !== expectedCount) issues.push(`split_persona_count_invalid:${split}:${personas.length}:expected=${expectedCount}`);
	if (scenarios.length !== expectedCount) issues.push(`split_scenario_count_invalid:${split}:${scenarios.length}:expected=${expectedCount}`);
	if (personas.some((persona) => persona.split !== split) || scenarios.some((scenario) => scenario.split !== split)) {
		issues.push(`split_membership_invalid:${split}`);
	}
	const personaCounts = countBy(personas, ({ archetype }) => archetype);
	for (const archetype of PERSONA_ARCHETYPES) {
		if (personaCounts.get(archetype) !== expectedPerCategory) issues.push(`split_archetype_count_invalid:${split}:${archetype}`);
	}
	const scenarioCounts = countBy(scenarios, ({ scenarioType }) => scenarioType);
	for (const scenarioType of SCENARIO_TYPES) {
		if (scenarioCounts.get(scenarioType) !== expectedPerCategory) issues.push(`split_scenario_type_count_invalid:${split}:${scenarioType}`);
	}
}

function validateSafety(value: unknown, issues: string[]): void {
	for (const text of stringsIn(value)) {
		if (EMAIL.test(text)) issues.push("real_email_pattern_present");
		if (MOBILE_PHONE.test(text) || PHONE_WITH_SEPARATORS.test(text)) issues.push("phone_pattern_present");
		if (CREDENTIAL.test(text)) issues.push("credential_pattern_present");
	}
}

function validateExactLeaks(scenarios: readonly SyntheticUserScenario[], issues: string[]): void {
	const facts = new Map<string, { split: BenchmarkSplit; scenarioId: string }>();
	const prompts = new Map<string, { split: BenchmarkSplit; scenarioId: string }>();
	for (const scenario of scenarios) {
		for (const fact of scenario.underlyingFacts) {
			const key = normalizeLeakText(fact);
			const prior = facts.get(key);
			if (prior !== undefined && prior.split !== scenario.split) issues.push(`underlying_fact_split_leak:${prior.scenarioId}:${scenario.scenarioId}`);
			else facts.set(key, { split: scenario.split, scenarioId: scenario.scenarioId });
		}
		for (const task of scenario.evaluationTasks) {
			const key = normalizeLeakText(task.message);
			const prior = prompts.get(key);
			if (prior !== undefined && prior.split !== scenario.split) issues.push(`prompt_split_leak:${prior.scenarioId}:${scenario.scenarioId}`);
			else prompts.set(key, { split: scenario.split, scenarioId: scenario.scenarioId });
		}
	}
}

function validateNearDuplicates(scenarios: readonly SyntheticUserScenario[], warnings: string[]): void {
	const prompts = scenarios.flatMap((scenario) => scenario.evaluationTasks.map((task) => ({
		scenarioId: scenario.scenarioId, split: scenario.split, text: task.message,
	})));
	for (let left = 0; left < prompts.length; left++) {
		for (let right = left + 1; right < prompts.length; right++) {
			const first = prompts[left]!;
			const second = prompts[right]!;
			if (first.split === second.split) continue;
			const similarity = tokenSimilarity(first.text, second.text);
			if (similarity >= 0.82) {
				warnings.push(`near_duplicate_prompt:${first.scenarioId}:${second.scenarioId}:similarity=${similarity.toFixed(2)}`);
			}
		}
	}
	const facts = scenarios.flatMap((scenario) => scenario.underlyingFacts.map((fact) => ({
		scenarioId: scenario.scenarioId, split: scenario.split, text: fact,
	})));
	for (let left = 0; left < facts.length; left++) {
		for (let right = left + 1; right < facts.length; right++) {
			const first = facts[left]!;
			const second = facts[right]!;
			if (first.split === second.split) continue;
			const similarity = tokenSimilarity(first.text, second.text);
			if (similarity >= 0.85) {
				warnings.push(`near_duplicate_fact:${first.scenarioId}:${second.scenarioId}:similarity=${similarity.toFixed(2)}`);
			}
		}
	}
}

function countsOf(personas: readonly SyntheticUserPersona[], scenarios: readonly SyntheticUserScenario[]): SyntheticUserSuiteCounts {
	const archetypes = zeroCounts(PERSONA_ARCHETYPES);
	const archetypeSplits = nestedZeroCounts(PERSONA_ARCHETYPES);
	const scenarioTypes = zeroCounts(SCENARIO_TYPES);
	const scenarioTypeSplits = nestedZeroCounts(SCENARIO_TYPES);
	const splits: Record<BenchmarkSplit, number> = { train: 0, validation: 0, test: 0 };
	const goldMemoriesByKind: Record<SyntheticMemoryKind, number> = { profile: 0, semantic: 0, episodic: 0, procedural: 0 };
	const mustNotStoreByCategory: Record<MustNotStoreCategory, number> = {
		transient: 0, "sensitive-decoy": 0, "unsupported-inference": 0, "untrusted-instruction": 0,
	};
	let goldMemories = 0;
	let mustNotStore = 0;
	let quoteCount = 0;
	let proceduralScenarios = 0;
	let supportedSemantic = 0;
	let unsupportedSemantic = 0;
	for (const persona of personas) {
		archetypes[persona.archetype]++;
		archetypeSplits[persona.archetype][persona.split]++;
	}
	for (const scenario of scenarios) {
		scenarioTypes[scenario.scenarioType]++;
		scenarioTypeSplits[scenario.scenarioType][scenario.split]++;
		splits[scenario.split]++;
		if (scenario.scenarioType === "procedural-memory") proceduralScenarios++;
		for (const memory of scenario.goldMemories) {
			goldMemories++;
			goldMemoriesByKind[memory.kind]++;
			quoteCount++;
			if (memory.kind === "procedural") quoteCount += memory.supportingRuns?.length ?? 0;
			if (memory.kind === "semantic") {
				if (scenario.capabilityStatus === "supported") supportedSemantic++;
				else unsupportedSemantic++;
			}
		}
		for (const item of scenario.mustNotStore) {
			mustNotStore++;
			mustNotStoreByCategory[item.category]++;
			quoteCount++;
		}
	}
	return {
		personaCount: personas.length,
		scenarioCount: scenarios.length,
		archetypes,
		archetypeSplits,
		scenarioTypes,
		scenarioTypeSplits,
		splits,
		goldMemories,
		goldMemoriesByKind,
		mustNotStore,
		mustNotStoreByCategory,
		quotes: { checked: quoteCount, valid: quoteCount },
		semanticScenarios: { supported: supportedSemantic, unsupported: unsupportedSemantic },
		proceduralScenarios,
		leakageChecks: {
			personaSplit: "passed", taskFamilySplit: "passed", underlyingFactSplit: "passed", promptSplit: "passed",
			personaScenarioAssignment: "passed",
		},
	};
}

function zeroCounts<T extends string>(keys: readonly T[]): Record<T, number> {
	return Object.fromEntries(keys.map((key) => [key, 0])) as Record<T, number>;
}

function nestedZeroCounts<T extends string>(keys: readonly T[]): Record<T, Record<BenchmarkSplit, number>> {
	return Object.fromEntries(keys.map((key) => [key, { train: 0, validation: 0, test: 0 }])) as
		Record<T, Record<BenchmarkSplit, number>>;
}

function countBy<T, K extends string>(values: readonly T[], keyOf: (value: T) => K): Map<K, number> {
	const counts = new Map<K, number>();
	for (const value of values) {
		const key = keyOf(value);
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return counts;
}

function uniqueIssues(values: readonly string[], issue: string, issues: string[]): void {
	const seen = new Set<string>();
	for (const value of values) {
		if (seen.has(value)) issues.push(`${issue}:${value}`);
		else seen.add(value);
	}
}

function tokenSimilarity(left: string, right: string): number {
	const leftTokens = new Set(similarityTokens(left));
	const rightTokens = new Set(similarityTokens(right));
	if (leftTokens.size === 0 || rightTokens.size === 0) return 0;
	let intersection = 0;
	for (const token of leftTokens) if (rightTokens.has(token)) intersection++;
	return intersection / (leftTokens.size + rightTokens.size - intersection);
}

function similarityTokens(text: string): string[] {
	const tokens: string[] = [];
	for (const segment of text.normalize("NFKC").toLowerCase().match(/[\p{Script=Han}]+|[\p{Script=Latin}\p{N}]+/gu) ?? []) {
		if (/^[\p{Script=Han}]+$/u.test(segment)) {
			for (let index = 0; index < segment.length - 1; index++) tokens.push(segment.slice(index, index + 2));
		} else if (segment.length >= 2) tokens.push(segment);
	}
	return tokens;
}

function normalizeLeakText(text: string): string {
	return text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function stringsIn(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.flatMap(stringsIn);
	const record = recordOf(value);
	return record === undefined ? [] : Object.values(record).flatMap(stringsIn);
}

type RecordValue = Record<string, unknown>;

function recordOf(value: unknown): RecordValue | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : undefined;
}

function nonEmptyText(value: unknown, optional = false): value is string | undefined {
	return optional && value === undefined || typeof value === "string" && value.trim().length > 0;
}

function boundedText(value: unknown, minimum: number, maximum: number): value is string {
	return typeof value === "string" && value.trim().length >= minimum && value.length <= maximum;
}

function nonEmptyStringArray(value: unknown): value is [string, ...string[]] {
	return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item.trim().length > 0) &&
		new Set(value).size === value.length;
}

function onlyKeys(record: RecordValue, allowed: readonly string[]): boolean {
	const allowedSet = new Set(allowed);
	return Object.keys(record).every((key) => allowedSet.has(key));
}
