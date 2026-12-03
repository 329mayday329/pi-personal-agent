// The single-cycle pump contract for always-on automations.

import { int, local, method, obj, opt, str } from "@earendil-works/p4/v1";
import { AutomationDelivery } from "./delivery-contract.ts";
import { AutomationRun } from "./runner-contract.ts";

/** The result of one scheduler, event, and delivery cycle. */
export const AutomationPumpResult = obj({
	promoted: int(),
	event: opt(AutomationRun),
	delivery: opt(AutomationDelivery),
});

/** The durable single-cycle pump for always-on automations. */
export const AutomationPump = local("automations.pump", {
	version: 1,
	params: {},
	members: {
		runOnce: method(
			obj({
				workerId: str(),
				now: int(),
				timerLeaseMs: int(),
				eventLeaseMs: int(),
				deliveryLeaseMs: int(),
				retryDelayMs: int(),
				timerLimit: int({ min: 1 }),
			}),
			AutomationPumpResult,
		),
	},
});
