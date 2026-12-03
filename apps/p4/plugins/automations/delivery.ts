// The durable outbox delivery runner with retryable adapter calls.

import { keyedEntries, type FacetHost, type P4Principal } from "@earendil-works/p4/v1";
import { AutomationOutbox } from "./outbox-contract.ts";
import { AutomationDeliverers, AutomationDeliveryRunner } from "./delivery-contract.ts";

/** Serves the outbox delivery adapters and runner on a p4 server host. */
export function serveAutomationDelivery(host: FacetHost<P4Principal>): void {
	host.serve(AutomationDeliverers, {
		compose: (table, { report }) => keyedEntries(table, (deliverer) => ({ [deliverer.destination]: deliverer }), report),
	});
	host.serve(AutomationDeliveryRunner, (_params, self) => {
		const deliverers = self.registry(AutomationDeliverers);
		const outbox = self.get(AutomationOutbox, {});
		return {
			deliverOnce: async ({ workerId, now, leaseMs, retryDelayMs }, context) => {
				const item = await outbox.claim({ workerId, now, leaseMs }, context);
				if (item === null) return null;
				try {
					const deliverer = deliverers.value.get(item.destination)?.value;
					if (deliverer === undefined) {
						await outbox.fail(
							{
								workerId,
								itemId: item.id,
								availableAt: now + retryDelayMs,
								error: `no deliverer for ${item.destination}`,
							},
							context,
						);
						return { itemId: item.id, status: "unhandled" };
					}
					await deliverer.deliver(item, context);
					await outbox.complete({ workerId, itemId: item.id, sentAt: now }, context);
					return { itemId: item.id, status: "sent" };
				} catch (error: unknown) {
					await outbox.fail(
						{
							workerId,
							itemId: item.id,
							availableAt: now + retryDelayMs,
							error: error instanceof Error ? error.message : String(error),
						},
						context,
					);
					return { itemId: item.id, status: "failed" };
				} finally {
					await outbox.unlock({ workerId }, context);
				}
			},
		};
	});
}
