// The timer-to-inbox scheduler that promotes due work with idempotent event writes.

import { type FacetHost, type P4Principal } from "@earendil-works/p4/v1";
import { AutomationInbox } from "./contract.ts";
import { AutomationScheduler } from "./scheduler-contract.ts";
import { AutomationTimers } from "./timers-contract.ts";

/** Serves the timer-to-inbox scheduler on a p4 server host. */
export function serveAutomationScheduler(host: FacetHost<P4Principal>): void {
	host.serve(AutomationScheduler, (_params, self) => {
		const inbox = self.get(AutomationInbox, {});
		const timers = self.get(AutomationTimers, {});
		return {
			tick: async ({ workerId, now, leaseMs, retryDelayMs, limit }, context) => {
				let promoted = 0;
				try {
					while (promoted < limit) {
						const timer = await timers.claimDue({ workerId, now, leaseMs }, context);
						if (timer === null) break;
						try {
							await inbox.enqueue(
								{
									source: "timer",
									sourceId: timer.id,
									kind: timer.kind,
									payload: timer.payload,
									availableAt: now,
								},
								context,
							);
							await timers.complete({ workerId, timerId: timer.timerId, firedAt: now }, context);
							promoted++;
						} catch (error: unknown) {
							await timers.fail(
								{
									workerId,
									timerId: timer.timerId,
									dueAt: now + retryDelayMs,
									error: error instanceof Error ? error.message : String(error),
								},
								context,
							);
						}
					}
					return promoted;
				} finally {
					await timers.unlock({ workerId }, context);
				}
			},
		};
	});
}
