// The always-on automations plugin's server facet.

import { defineFacet } from "@earendil-works/p4/v1";
import { serveAutomationInbox } from "./store.ts";
import { serveAutomationTimers } from "./timers-store.ts";

/** Loads the durable application event inbox. */
export default defineFacet((host) => {
	serveAutomationInbox(host);
	serveAutomationTimers(host);
});
