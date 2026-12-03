// The notification outbox deduplicates deliveries and supports retryable claims.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/p4/v1";
import { world } from "../../things/test/world.ts";
import automationsServer from "../server.ts";
import { AutomationOutbox } from "../outbox-contract.ts";

describe("the always-on notification outbox", () => {
	it("deduplicates deliveries and retries failed sends", async () => {
		const running = await world(context, [{ name: "@earendil-works/p4-automations", facet: automationsServer }]);
		try {
			const outbox = await running.host.get(AutomationOutbox, {}, context);
			const draft = { destination: "webhook:test", dedupeKey: "event-1", payload: "first", availableAt: 100 };
			const first = await outbox.enqueue(draft, context);
			const duplicate = await outbox.enqueue({ ...draft, payload: "duplicate" }, context);
			assert.equal(duplicate.id, first.id);
			assert.equal(duplicate.payload, "first");

			const claimed = await outbox.claim({ workerId: "delivery-a", now: 100, leaseMs: 1_000 }, context);
			assert.equal(claimed?.status, "processing");
			assert.equal(
				await outbox.claim({ workerId: "delivery-b", now: 200, leaseMs: 1_000 }, context),
				null,
			);
			const failed = await outbox.fail(
				{ workerId: "delivery-a", itemId: first.id, availableAt: 500, error: "temporary" },
				context,
			);
			assert.equal(failed.status, "pending");
			assert.equal(await outbox.claim({ workerId: "delivery-a", now: 499, leaseMs: 1_000 }, context), null);
			assert.equal((await outbox.claim({ workerId: "delivery-a", now: 500, leaseMs: 1_000 }, context))?.id, first.id);
			const sent = await outbox.complete({ workerId: "delivery-a", itemId: first.id, sentAt: 550 }, context);
			assert.equal(sent.status, "sent");
			await outbox.unlock({ workerId: "delivery-a" }, context);
			assert.equal((await outbox.items.of.page({ status: "sent" }, 10, context)).items.length, 1);
		} finally {
			await running.close(context);
		}
	});

	it("reclaims a delivery after its lease expires", async () => {
		const running = await world(context, [{ name: "@earendil-works/p4-automations", facet: automationsServer }]);
		try {
			const outbox = await running.host.get(AutomationOutbox, {}, context);
			const item = await outbox.enqueue(
				{ destination: "webhook:test", dedupeKey: "lease-1", payload: "lease", availableAt: 100 },
				context,
			);
			await outbox.claim({ workerId: "delivery-a", now: 100, leaseMs: 10 }, context);
			assert.equal(await outbox.claim({ workerId: "delivery-b", now: 105, leaseMs: 10 }, context), null);
			const reclaimed = await outbox.claim({ workerId: "delivery-b", now: 111, leaseMs: 10 }, context);
			assert.equal(reclaimed?.id, item.id);
			assert.equal(reclaimed?.claimedBy, "delivery-b");
			assert.equal(reclaimed?.attempts, 2);
		} finally {
			await running.close(context);
		}
	});
});
