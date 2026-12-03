// The durable notification outbox contract for always-on automations.

import { int, local, method, nul, obj, oneOf, opt, queries, str, type Static, union } from "@earendil-works/p4/v1";

/** The lifecycle state of an outbox delivery. */
export const AutomationOutboxStatus = oneOf("pending", "processing", "sent");

/** The lifecycle state of an outbox delivery. */
export type AutomationOutboxStatus = Static<typeof AutomationOutboxStatus>;

/** A durable notification waiting for an external delivery adapter. */
export const AutomationOutboxItem = obj({
	id: str(),
	destination: str(),
	dedupeKey: str(),
	payload: str(),
	status: AutomationOutboxStatus,
	attempts: int(),
	availableAt: int(),
	claimedBy: opt(str()),
	claimedAt: opt(int()),
	sentAt: opt(int()),
	lastError: opt(str()),
});

/** A durable notification waiting for an external delivery adapter. */
export type AutomationOutboxItem = Static<typeof AutomationOutboxItem>;

/** The durable notification outbox and its delivery operations. */
export const AutomationOutbox = local("automations.outbox", {
	version: 1,
	params: {},
	members: {
		items: queries(AutomationOutboxItem, { of: obj({ status: opt(AutomationOutboxStatus) }) }),
		enqueue: method(
			obj({ destination: str(), dedupeKey: str(), payload: str(), availableAt: int() }),
			AutomationOutboxItem,
		),
		claim: method(obj({ workerId: str(), now: int(), leaseMs: int() }), union([AutomationOutboxItem, nul()])),
		complete: method(obj({ workerId: str(), itemId: str(), sentAt: int() }), AutomationOutboxItem),
		fail: method(obj({ workerId: str(), itemId: str(), availableAt: int(), error: str() }), AutomationOutboxItem),
		unlock: method(obj({ workerId: str() })),
	},
});
