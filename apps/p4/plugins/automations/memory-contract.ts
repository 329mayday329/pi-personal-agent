// The durable memory contract for always-on automations.

import { int, local, method, nul, obj, opt, queries, str, type Static, union } from "@earendil-works/p4/v1";

/** A durable memory value addressed by scope and key. */
export const AutomationMemoryEntry = obj({
	id: str(),
	scope: str(),
	key: str(),
	value: str(),
	updatedAt: int(),
});

/** A durable memory value addressed by scope and key. */
export type AutomationMemoryEntry = Static<typeof AutomationMemoryEntry>;

/** The durable memory store for automation state. */
export const AutomationMemory = local("automations.memory", {
	version: 1,
	params: {},
	members: {
		entries: queries(AutomationMemoryEntry, { of: obj({ scope: opt(str()) }) }),
		put: method(obj({ scope: str(), key: str(), value: str(), updatedAt: int() }), AutomationMemoryEntry),
		get: method(obj({ scope: str(), key: str() }), union([AutomationMemoryEntry, nul()])),
		remove: method(obj({ scope: str(), key: str() }), union([AutomationMemoryEntry, nul()])),
	},
});
