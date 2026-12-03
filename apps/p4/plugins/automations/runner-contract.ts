// The durable event run loop contract for always-on automations.

import type { Ctx, P4Principal, Reference, TableItem } from "@earendil-works/p4/v1";
import { defineRegistry, int, local, method, nul, obj, oneOf, str, union } from "@earendil-works/p4/v1";
import type { AutomationEvent } from "./contract.ts";
import { AutomationMemory } from "./memory-contract.ts";
import { AutomationOutbox } from "./outbox-contract.ts";
import { AutomationPermissions } from "./permissions-contract.ts";

/** The durable services available to an event handler. */
export type AutomationRunServices = {
	readonly memory: Reference<typeof AutomationMemory>;
	readonly outbox: Reference<typeof AutomationOutbox>;
	readonly permissions: Reference<typeof AutomationPermissions>;
};

/** A server-side handler for one event kind. */
export type AutomationHandler = {
	readonly kind: string;
	readonly run: (
		event: AutomationEvent,
		services: AutomationRunServices,
		context: Ctx<P4Principal>,
	) => Promise<void>;
};

/** The registered event handlers, keyed by event kind. */
export const AutomationHandlers = defineRegistry<AutomationHandler, ReadonlyMap<string, TableItem<AutomationHandler>>>(
	"automations.handlers",
	{ version: 1 },
);

/** The outcome of one event run. */
export const AutomationRun = obj({
	eventId: str(),
	status: oneOf("completed", "waiting", "denied", "failed", "unhandled"),
});

/** The durable event run loop. */
export const AutomationRunner = local("automations.runner", {
	version: 1,
	params: {},
	members: {
		runOnce: method(
			obj({ workerId: str(), now: int(), leaseMs: int(), retryDelayMs: int() }),
			union([AutomationRun, nul()]),
		),
	},
});
