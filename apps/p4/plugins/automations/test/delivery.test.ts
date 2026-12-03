// The outbox delivery runner calls a destination adapter and confirms the sent row.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/p4/v1";
import { world } from "../../things/test/world.ts";
import automationsServer from "../server.ts";
import { AutomationOutbox } from "../outbox-contract.ts";
import { AutomationDeliverers, AutomationDeliveryRunner } from "../delivery-contract.ts";

describe("the always-on outbox delivery runner", () => {
	it("delivers through a registered adapter and marks the item sent", async () => {
		const delivered: string[] = [];
		const adapter = defineFacet((_host, self) => {
			self.contribute(AutomationDeliverers, {
				destination: "webhook:test",
				deliver: async (item) => {
					delivered.push(item.payload);
				},
			});
		});
		const running = await world(context, [
			{ name: "@earendil-works/p4-automations", facet: automationsServer },
			{ name: "test-automation-deliverer", facet: adapter },
		]);
		try {
			const outbox = await running.host.get(AutomationOutbox, {}, context);
			const runner = await running.host.get(AutomationDeliveryRunner, {}, context);
			const item = await outbox.enqueue(
				{ destination: "webhook:test", dedupeKey: "delivery-1", payload: "hello", availableAt: 100 },
				context,
			);
			assert.deepEqual(
				await runner.deliverOnce({ workerId: "delivery-a", now: 100, leaseMs: 1_000, retryDelayMs: 100 }, context),
				{ itemId: item.id, status: "sent" },
			);
			assert.deepEqual(delivered, ["hello"]);
			assert.equal((await outbox.items.of.page({ status: "sent" }, 10, context)).items.length, 1);
		} finally {
			await running.close(context);
		}
	});
});
