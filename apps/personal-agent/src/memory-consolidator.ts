// Promotes durable raw memory entries into the owner-review candidate queue.

import type { MemoryCandidateStore } from "./memory-candidate-store.ts";
import type { MemoryRawStore } from "./memory-raw-store.ts";

/** Applies pending raw proposals to the review queue with retry-safe candidate writes. */
export class MemoryConsolidator {
	readonly #raw: MemoryRawStore;
	readonly #candidates: MemoryCandidateStore;

	constructor(raw: MemoryRawStore, candidates: MemoryCandidateStore) {
		this.#raw = raw;
		this.#candidates = candidates;
	}

	processDue(): void {
		for (;;) {
			const claim = this.#raw.claim(Date.now(), 180_000);
			if (claim === undefined) return;
			try {
				if (claim.draft.kind !== "procedural") {
					this.#candidates.propose(claim.traceId, claim.projectId, claim.taskKind, [{
						draft: claim.draft,
						evidence: claim.evidence,
					}]);
				} else {
					const supportingRuns = this.#raw.supportingRuns(claim);
					if (supportingRuns.length >= 3) {
						this.#candidates.propose(claim.traceId, claim.projectId, claim.taskKind, [{
							draft: claim.draft,
							evidence: { ...claim.evidence, supportingRuns },
						}]);
					}
				}
				this.#raw.complete(claim);
			} catch {
				this.#raw.retry(claim, "consolidation_failed", Date.now());
			}
		}
	}
}
