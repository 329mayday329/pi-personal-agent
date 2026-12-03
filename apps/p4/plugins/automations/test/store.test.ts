// The event inbox persists events, deduplicates source identities, and permits one consumer lease at a time.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/p4/v1";
import { world } from "../../things/test/world.ts";
import { AutomationInbox } from "../contract.ts";
import automationsServer from "../server.ts";

describe("the always-on event inbox", () => {
	it("deduplicates source identities and serializes consumer claims", async () => {
		const running = await world(context, [{ name: "@earendil-works/p4-automations", facet: automationsServer }]);
		try {
			const inbox = await running.host.get(AutomationInbox, {}, context);
			const draft = { source: "test", sourceId: "commit-1", kind: "repo.commit", payload: "first", availableAt: 100 };
			const first = await inbox.enqueue(draft, context);
			const duplicate = await inbox.enqueue({ ...draft, payload: "duplicate" }, context);
			assert.equal(duplicate.id, first.id);
			assert.equal(duplicate.payload, "first");

			const claimed = await inbox.claim({ workerId: "worker-a", now: 100, leaseMs: 1_000 }, context);
			assert.equal(claimed?.id, first.id);
			assert.equal(claimed?.status, "processing");
			assert.equal(claimed?.attempts, 1);
			assert.equal(
				await inbox.claim({ workerId: "worker-b", now: 200, leaseMs: 1_000 }, context),
				null,
			);

			const completed = await inbox.complete(
				{ workerId: "worker-a", eventId: first.id, finishedAt: 250 },
				context,
			);
			assert.equal(completed.status, "completed");
			await inbox.unlock({ workerId: "worker-a" }, context);
			assert.equal((await inbox.events.of.page({ status: "completed" }, 10, context)).items.length, 1);
		} finally {
			await running.close(context);
		}
	});

	it("returns failed events to the pending queue at their retry time", async () => {
		const running = await world(context, [{ name: "@earendil-works/p4-automations", facet: automationsServer }]);
		try {
			const inbox = await running.host.get(AutomationInbox, {}, context);
			const event = await inbox.enqueue(
				{ source: "test", sourceId: "retry-1", kind: "repo.commit", payload: "retry", availableAt: 100 },
				context,
			);
			await inbox.claim({ workerId: "worker-a", now: 100, leaseMs: 1_000 }, context);
			const failed = await inbox.fail(
				{ workerId: "worker-a", eventId: event.id, availableAt: 500, error: "temporary" },
				context,
			);
			assert.equal(failed.status, "pending");
			assert.equal(failed.availableAt, 500);
			assert.equal(await inbox.claim({ workerId: "worker-a", now: 499, leaseMs: 1_000 }, context), null);
			assert.equal((await inbox.claim({ workerId: "worker-a", now: 500, leaseMs: 1_000 }, context))?.id, event.id);
		} finally {
			await running.close(context);
		}
	});

	it("reclaims an event after its consumer lease expires", async () => {
		const running = await world(context, [{ name: "@earendil-works/p4-automations", facet: automationsServer }]);
		try {
			const inbox = await running.host.get(AutomationInbox, {}, context);
			const event = await inbox.enqueue(
				{ source: "test", sourceId: "lease-1", kind: "repo.commit", payload: "lease", availableAt: 100 },
				context,
			);
			await inbox.claim({ workerId: "worker-a", now: 100, leaseMs: 10 }, context);
			assert.equal(await inbox.claim({ workerId: "worker-b", now: 105, leaseMs: 10 }, context), null);
			const reclaimed = await inbox.claim({ workerId: "worker-b", now: 111, leaseMs: 10 }, context);
			assert.equal(reclaimed?.id, event.id);
			assert.equal(reclaimed?.claimedBy, "worker-b");
			assert.equal(reclaimed?.attempts, 2);
		} finally {
			await running.close(context);
		}
	});
});
