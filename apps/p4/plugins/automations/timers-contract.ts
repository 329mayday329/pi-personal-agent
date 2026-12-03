// The durable timer contract for always-on automations.

import { int, local, method, nul, obj, oneOf, opt, queries, str, type Static, union } from "@earendil-works/p4/v1";

/** The lifecycle state of a scheduled timer. */
export const AutomationTimerStatus = oneOf("pending", "processing", "fired", "cancelled");

/** The lifecycle state of a scheduled timer. */
export type AutomationTimerStatus = Static<typeof AutomationTimerStatus>;

/** A persisted timer that can produce one inbox event. */
export const AutomationTimer = obj({
	id: str(),
	source: str(),
	timerId: str(),
	kind: str(),
	payload: str(),
	status: AutomationTimerStatus,
	attempts: int(),
	dueAt: int(),
	claimedBy: opt(str()),
	claimedAt: opt(int()),
	firedAt: opt(int()),
	lastError: opt(str()),
});

/** A persisted timer that can produce one inbox event. */
export type AutomationTimer = Static<typeof AutomationTimer>;

/** The durable timer store and its scheduler-facing operations. */
export const AutomationTimers = local("automations.timers", {
	version: 1,
	params: {},
	members: {
		timers: queries(AutomationTimer, { of: obj({ status: opt(AutomationTimerStatus) }) }),
		schedule: method(
			obj({ source: str(), timerId: str(), kind: str(), payload: str(), dueAt: int() }),
			AutomationTimer,
		),
		claimDue: method(obj({ workerId: str(), now: int(), leaseMs: int() }), union([AutomationTimer, nul()])),
		complete: method(obj({ workerId: str(), timerId: str(), firedAt: int() }), AutomationTimer),
		fail: method(obj({ workerId: str(), timerId: str(), dueAt: int(), error: str() }), AutomationTimer),
		cancel: method(obj({ source: str(), timerId: str() }), union([AutomationTimer, nul()])),
		unlock: method(obj({ workerId: str() })),
	},
});
