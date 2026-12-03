// Permission policies and approval requests remain available after updates and repeated resolution calls.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/p4/v1";
import { world } from "../../things/test/world.ts";
import automationsServer from "../server.ts";
import { AutomationPermissions } from "../permissions-contract.ts";

describe("the always-on permission store", () => {
	it("upserts policies and preserves deferred approval decisions", async () => {
		const running = await world(context, [{ name: "@earendil-works/p4-automations", facet: automationsServer }]);
		try {
			const permissions = await running.host.get(AutomationPermissions, {}, context);
			assert.equal(await permissions.getPolicy({ scope: "agent-1", action: "send" }, context), null);
			const policy = await permissions.setPolicy(
				{ scope: "agent-1", action: "send", decision: "ask", updatedAt: 100 },
				context,
			);
			const updated = await permissions.setPolicy(
				{ scope: "agent-1", action: "send", decision: "allow", updatedAt: 200 },
				context,
			);
			assert.equal(updated.id, policy.id);
			assert.equal((await permissions.getPolicy({ scope: "agent-1", action: "send" }, context))?.decision, "allow");

			const request = await permissions.requestApproval(
				{
					scope: "agent-1",
					requestId: "approval-1",
					action: "send",
					request: "send message",
					requestedAt: 300,
				},
				context,
			);
			assert.equal(
				(await permissions.requestApproval(
					{
						scope: "agent-1",
						requestId: "approval-1",
						action: "send",
						request: "duplicate",
						requestedAt: 301,
					},
					context,
				))?.id,
				request.id,
			);
			const approved = await permissions.resolveApproval(
				{ approvalId: request.id, status: "approved", resolvedAt: 400 },
				context,
			);
			assert.equal(approved.status, "approved");
			assert.equal(
				(await permissions.resolveApproval(
					{ approvalId: request.id, status: "denied", resolvedAt: 500 },
					context,
				))?.status,
				"approved",
			);
			assert.equal((await permissions.approvals.of.page({ status: "approved" }, 10, context)).items.length, 1);
		} finally {
			await running.close(context);
		}
	});
});
