// The durable timer-to-inbox scheduler contract for always-on automations.

import { int, local, method, obj, str } from "@earendil-works/p4/v1";

/** The scheduler that promotes due timers into the event inbox. */
export const AutomationScheduler = local("automations.scheduler", {
	version: 1,
	params: {},
	members: {
		tick: method(
			obj({ workerId: str(), now: int(), leaseMs: int(), retryDelayMs: int(), limit: int({ min: 1 }) }),
			int(),
		),
	},
});
