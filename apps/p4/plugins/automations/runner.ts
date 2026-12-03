// The durable event run loop that applies permissions before invoking a handler.

import { keyedEntries, type Ctx, type FacetHost, type P4Principal, type Reference } from "@earendil-works/p4/v1";
import { AutomationInbox, type AutomationEvent } from "./contract.ts";
import { AutomationMemory } from "./memory-contract.ts";
import { AutomationOutbox } from "./outbox-contract.ts";
import { AutomationPermissionDecision, AutomationPermissions } from "./permissions-contract.ts";
import { AutomationHandlers, AutomationRunner } from "./runner-contract.ts";

/** Serves the durable event run loop and its handler registry on a p4 server host. */
export function serveAutomationRunner(host: FacetHost<P4Principal>): void {
	host.serve(AutomationHandlers, {
		compose: (table, { report }) => keyedEntries(table, (handler) => ({ [handler.kind]: handler }), report),
	});
	host.serve(AutomationRunner, (_params, self) => {
		const handlers = self.registry(AutomationHandlers);
		const inbox = self.get(AutomationInbox, {});
		const memory = self.get(AutomationMemory, {});
		const outbox = self.get(AutomationOutbox, {});
		const permissions = self.get(AutomationPermissions, {});
		return {
			runOnce: async ({ workerId, now, leaseMs, retryDelayMs }, context) => {
				const event = await inbox.claim({ workerId, now, leaseMs }, context);
				if (event === null) return null;
				try {
					const decision = await permissions.getPolicy(
						{ scope: event.source, action: event.kind },
						context,
					);
					const permission = await permissionOf(event, decision, permissions, now, context);
					if (permission !== "allow") {
						if (permission === "deny") await inbox.complete({ workerId, eventId: event.id, finishedAt: now }, context);
						else
							await inbox.fail(
								{
									workerId,
									eventId: event.id,
									availableAt: now + retryDelayMs,
									error: "approval pending",
								},
								context,
							);
						return { eventId: event.id, status: permission === "deny" ? "denied" : "waiting" };
					}

					const handler = handlers.value.get(event.kind)?.value;
					if (handler === undefined) {
						await inbox.fail(
							{ workerId, eventId: event.id, availableAt: now + retryDelayMs, error: `no handler for ${event.kind}` },
							context,
						);
						return { eventId: event.id, status: "unhandled" };
					}
					await handler.run(event, { memory, outbox, permissions }, context);
					await inbox.complete({ workerId, eventId: event.id, finishedAt: now }, context);
					return { eventId: event.id, status: "completed" };
				} catch (error: unknown) {
					await inbox.fail(
						{
							workerId,
							eventId: event.id,
							availableAt: now + retryDelayMs,
							error: error instanceof Error ? error.message : String(error),
						},
						context,
					);
					return { eventId: event.id, status: "failed" };
				} finally {
					await inbox.unlock({ workerId }, context);
				}
			},
		};
	});
}

/** Decides whether an event may run, creating or reading an approval when required. */
async function permissionOf(
	event: AutomationEvent,
	policy: { readonly decision: AutomationPermissionDecision } | null,
	permissions: Reference<typeof AutomationPermissions>,
	now: number,
	context: Ctx<P4Principal>,
): Promise<"allow" | "ask" | "deny"> {
	if (policy === null || policy.decision === "allow") return "allow";
	if (policy.decision === "deny") return "deny";
	const approval = await permissions.getApproval({ scope: event.source, requestId: event.sourceId }, context);
	if (approval?.status === "approved") return "allow";
	if (approval?.status === "denied") return "deny";
	await permissions.requestApproval(
		{
			scope: event.source,
			requestId: event.sourceId,
			action: event.kind,
			request: event.payload,
			requestedAt: now,
		},
		context,
	);
	return "ask";
}
