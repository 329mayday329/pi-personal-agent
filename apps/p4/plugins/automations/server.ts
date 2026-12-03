// The always-on automations plugin's server facet.

import { defineFacet } from "@earendil-works/p4/v1";
import { serveAutomationDelivery } from "./delivery.ts";
import { serveAutomationMemory } from "./memory-store.ts";
import { serveAutomationOutbox } from "./outbox-store.ts";
import { serveAutomationPermissions } from "./permissions-store.ts";
import { serveAutomationPump } from "./pump.ts";
import { serveAutomationRunner } from "./runner.ts";
import { serveAutomationScheduler } from "./scheduler.ts";
import { serveAutomationInbox } from "./store.ts";
import { serveAutomationTimers } from "./timers-store.ts";

/** Loads the durable application event inbox. */
export default defineFacet((host) => {
	serveAutomationInbox(host);
	serveAutomationTimers(host);
	serveAutomationScheduler(host);
	serveAutomationMemory(host);
	serveAutomationPermissions(host);
	serveAutomationOutbox(host);
	serveAutomationRunner(host);
	serveAutomationDelivery(host);
	serveAutomationPump(host);
});
