// The durable event inbox contract for always-on automations.

import { int, local, method, nul, obj, oneOf, opt, queries, str, type Static, union } from "@earendil-works/p4/v1";

/** The lifecycle state of an event in the application inbox. */
export const AutomationEventStatus = oneOf("pending", "processing", "completed");

/** The lifecycle state of an event in the application inbox. */
export type AutomationEventStatus = Static<typeof AutomationEventStatus>;

/** A persisted event accepted by the application inbox. */
export const AutomationEvent = obj({
	id: str(),
	source: str(),
	sourceId: str(),
	kind: str(),
	payload: str(),
	status: AutomationEventStatus,
	attempts: int(),
	availableAt: int(),
	claimedBy: opt(str()),
	claimedAt: opt(int()),
	finishedAt: opt(int()),
	lastError: opt(str()),
});

/** A persisted event accepted by the application inbox. */
export type AutomationEvent = Static<typeof AutomationEvent>;

/** The application event inbox and its single-consumer operations. */
export const AutomationInbox = local("automations.inbox", {
	version: 1,
	params: {},
	members: {
		events: queries(AutomationEvent, { of: obj({ status: opt(AutomationEventStatus) }) }),
		enqueue: method(
			obj({ source: str(), sourceId: str(), kind: str(), payload: str(), availableAt: int() }),
			AutomationEvent,
		),
		claim: method(obj({ workerId: str(), now: int(), leaseMs: int() }), union([AutomationEvent, nul()])),
		complete: method(obj({ workerId: str(), eventId: str(), finishedAt: int() }), AutomationEvent),
		fail: method(obj({ workerId: str(), eventId: str(), availableAt: int(), error: str() }), AutomationEvent),
		unlock: method(obj({ workerId: str() })),
	},
});
