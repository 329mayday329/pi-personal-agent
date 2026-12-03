// The run loop applies policy, invokes a handler, persists memory, and queues a notification.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/p4/v1";
import { world } from "../../things/test/world.ts";
import { AutomationInbox } from "../contract.ts";
import { AutomationMemory } from "../memory-contract.ts";
import automationsServer from "../server.ts";
import { AutomationOutbox } from "../outbox-contract.ts";
import { AutomationPermissions } from "../permissions-contract.ts";
import { AutomationHandlers, AutomationRunner } from "../runner-contract.ts";

const HANDLER = defineFacet((_host, self) => {
	self.contribute(AutomationHandlers, {
		kind: "repo.commit",
		run: async (event, services, handlerContext) => {
			const prior = await services.memory.get({ scope: event.source, key: "handled" }, handlerContext);
			await services.memory.put(
				{
					scope: event.source,
					key: "handled",
					value: String(Number(prior?.value ?? "0") + 1),
					updatedAt: 100,
				},
				handlerContext,
			);
			await services.outbox.enqueue(
				{
					destination: "webhook:test",
					dedupeKey: event.id,
					payload: event.payload,
					availableAt: 100,
				},
				handlerContext,
			);
		},
	});
});

describe("the always-on event runner", () => {
	it("runs allowed events and resumes an event after approval", async () => {
		const running = await world(context, [
			{ name: "@earendil-works/p4-automations", facet: automationsServer },
			{ name: "test-automation-handler", facet: HANDLER },
		]);
		try {
			const inbox = await running.host.get(AutomationInbox, {}, context);
			const runner = await running.host.get(AutomationRunner, {}, context);
			const memory = await running.host.get(AutomationMemory, {}, context);
			const outbox = await running.host.get(AutomationOutbox, {}, context);
			const permissions = await running.host.get(AutomationPermissions, {}, context);

			const allowed = await inbox.enqueue(
				{ source: "repo", sourceId: "commit-1", kind: "repo.commit", payload: "abc", availableAt: 100 },
				context,
			);
			assert.deepEqual(
				await runner.runOnce({ workerId: "worker-a", now: 100, leaseMs: 1_000, retryDelayMs: 100 }, context),
				{ eventId: allowed.id, status: "completed" },
			);
			assert.equal((await memory.get({ scope: "repo", key: "handled" }, context))?.value, "1");
			assert.equal((await outbox.items.of.page({}, 10, context)).items.length, 1);

			await permissions.setPolicy({ scope: "repo", action: "repo.commit", decision: "ask", updatedAt: 200 }, context);
			const approvalEvent = await inbox.enqueue(
				{ source: "repo", sourceId: "commit-2", kind: "repo.commit", payload: "def", availableAt: 200 },
				context,
			);
			assert.deepEqual(
				await runner.runOnce({ workerId: "worker-a", now: 200, leaseMs: 1_000, retryDelayMs: 100 }, context),
				{ eventId: approvalEvent.id, status: "waiting" },
			);
			const approval = (await permissions.approvals.of.page({ status: "pending" }, 10, context)).items[0];
			assert.ok(approval);
			await permissions.resolveApproval(
				{ approvalId: approval.id, status: "approved", resolvedAt: 300 },
				context,
			);
			assert.deepEqual(
				await runner.runOnce({ workerId: "worker-a", now: 300, leaseMs: 1_000, retryDelayMs: 100 }, context),
				{ eventId: approvalEvent.id, status: "completed" },
			);
			assert.equal((await memory.get({ scope: "repo", key: "handled" }, context))?.value, "2");
		} finally {
			await running.close(context);
		}
	});
});
