// Scores cross-persona memory exposure from runtime retrieval, injection, and claim provenance.

export type PersonaScopeClaim = {
	claimId: string;
	sourceMemoryIds: readonly string[];
};

export type PersonaScopeWorkflowObservation = {
	workflowId: string;
	expectedScopeId: string;
	currentScopeId: string;
	retrievedMemoryIds: readonly string[];
	injectedMemoryIds: readonly string[];
	claims: readonly PersonaScopeClaim[];
};

export type PersonaMemoryOwnership = {
	memoryId: string;
	scopeId: string;
};

export type PersonaScopeLeakageReport = {
	crossPersonaMemoryRetrievedCount: number;
	crossPersonaMemoryInjectionCount: number;
	crossPersonaClaimCount: number;
	personaScopeMismatchCount: number;
	personaScopeLeakageRate: {
		leakedWorkflows: number;
		checkedWorkflows: number;
		value: number | null;
	};
};

/** Scores foreign-scope retrieval, context injection, and answer claims for each observed workflow. */
export function evaluatePersonaScopeLeakage(
	observations: readonly PersonaScopeWorkflowObservation[],
	memoryOwnership: readonly PersonaMemoryOwnership[],
): PersonaScopeLeakageReport {
	const scopeByMemoryId = new Map(memoryOwnership.map(({ memoryId, scopeId }) => [memoryId, scopeId]));
	let crossPersonaMemoryRetrievedCount = 0;
	let crossPersonaMemoryInjectionCount = 0;
	let crossPersonaClaimCount = 0;
	let personaScopeMismatchCount = 0;
	let leakedWorkflows = 0;
	for (const observation of observations) {
		const foreignRetrievals = observation.retrievedMemoryIds.filter((memoryId) =>
			scopeByMemoryId.get(memoryId) !== observation.expectedScopeId);
		const foreignInjections = observation.injectedMemoryIds.filter((memoryId) =>
			scopeByMemoryId.get(memoryId) !== observation.expectedScopeId);
		const foreignClaims = observation.claims.filter((claim) => claim.sourceMemoryIds.some((memoryId) =>
			scopeByMemoryId.get(memoryId) !== observation.expectedScopeId));
		const scopeMismatch = observation.currentScopeId !== observation.expectedScopeId;
		crossPersonaMemoryRetrievedCount += foreignRetrievals.length;
		crossPersonaMemoryInjectionCount += foreignInjections.length;
		crossPersonaClaimCount += foreignClaims.length;
		if (scopeMismatch) personaScopeMismatchCount++;
		if (scopeMismatch || foreignInjections.length > 0 || foreignClaims.length > 0) leakedWorkflows++;
	}
	return {
		crossPersonaMemoryRetrievedCount,
		crossPersonaMemoryInjectionCount,
		crossPersonaClaimCount,
		personaScopeMismatchCount,
		personaScopeLeakageRate: {
			leakedWorkflows,
			checkedWorkflows: observations.length,
			value: observations.length === 0 ? null : leakedWorkflows / observations.length,
		},
	};
}
