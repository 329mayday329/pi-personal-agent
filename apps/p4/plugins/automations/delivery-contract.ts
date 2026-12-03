// The durable outbox delivery runner contract for always-on automations.

import type { Ctx, P4Principal, TableItem } from "@earendil-works/p4/v1";
import { defineRegistry, int, local, method, nul, obj, oneOf, str, union } from "@earendil-works/p4/v1";
import type { AutomationOutboxItem } from "./outbox-contract.ts";

/** A server-side adapter for one outbox destination. */
export type AutomationDeliverer = {
	readonly destination: string;
	readonly deliver: (item: AutomationOutboxItem, context: Ctx<P4Principal>) => Promise<void>;
};

/** The registered outbox delivery adapters, keyed by destination. */
export const AutomationDeliverers = defineRegistry<
	AutomationDeliverer,
	ReadonlyMap<string, TableItem<AutomationDeliverer>>
>("automations.deliverers", { version: 1 });

/** The outcome of one outbox delivery attempt. */
export const AutomationDelivery = obj({
	itemId: str(),
	status: oneOf("sent", "failed", "unhandled"),
});

/** The durable outbox delivery runner. */
export const AutomationDeliveryRunner = local("automations.delivery-runner", {
	version: 1,
	params: {},
	members: {
		deliverOnce: method(
			obj({ workerId: str(), now: int(), leaseMs: int(), retryDelayMs: int() }),
			union([AutomationDelivery, nul()]),
		),
	},
});
