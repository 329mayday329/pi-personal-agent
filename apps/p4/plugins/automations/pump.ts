// The single-cycle pump that advances every durable automation stage.

import { type FacetHost, type P4Principal } from "@earendil-works/p4/v1";
import { AutomationDeliveryRunner } from "./delivery-contract.ts";
import { AutomationPump } from "./pump-contract.ts";
import { AutomationRunner } from "./runner-contract.ts";
import { AutomationScheduler } from "./scheduler-contract.ts";

/** Serves the single-cycle automation pump on a p4 server host. */
export function serveAutomationPump(host: FacetHost<P4Principal>): void {
	host.serve(AutomationPump, (_params, self) => {
		const scheduler = self.get(AutomationScheduler, {});
		const runner = self.get(AutomationRunner, {});
		const delivery = self.get(AutomationDeliveryRunner, {});
		return {
			runOnce: async (
				{ workerId, now, timerLeaseMs, eventLeaseMs, deliveryLeaseMs, retryDelayMs, timerLimit },
				context,
			) => {
				const promoted = await scheduler.tick(
					{ workerId, now, leaseMs: timerLeaseMs, retryDelayMs, limit: timerLimit },
					context,
				);
				const event = await runner.runOnce({ workerId, now, leaseMs: eventLeaseMs, retryDelayMs }, context);
				const delivered = await delivery.deliverOnce(
					{ workerId, now, leaseMs: deliveryLeaseMs, retryDelayMs },
					context,
				);
				return { promoted, event: event ?? undefined, delivery: delivered ?? undefined };
			},
		};
	});
}
