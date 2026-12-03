// The automation pump advances a timer through a handler and external delivery.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/p4/v1";
import { world } from "../../things/test/world.ts";
import automationsServer from "../server.ts";
import { AutomationInbox } from "../contract.ts";
import { AutomationDeliverers, AutomationDeliveryRunner } from "../delivery-contract.ts";
import { AutomationOutbox } from "../outbox-contract.ts";
import { AutomationHandlers } from "../runner-contract.ts";
import { AutomationTimers } from "../timers-contract.ts";
import { AutomationPump } from "../pump-contract.ts";

describe("the always-on automation pump", () => {
	it("advances a due timer through handling and notification delivery", async () => {
		const delivered: string[] = [];
		const handler = defineFacet((_host, self) => {
			self.contribute(AutomationHandlers, {
				kind: "timer.reminder",
				run: async (event, services, handlerContext) => {
					await services.outbox.enqueue(
						{
							destination: "test:delivery",
							dedupeKey: event.id,
							payload: event.payload,
							availableAt: 100,
						},
						handlerContext,
					);
				},
			});
		});
		const deliverer = defineFacet((_host, self) => {
			self.contribute(AutomationDeliverers, {
				destination: "test:delivery",
				deliver: async (item) => {
					delivered.push(item.payload);
				},
			});
		});
		const running = await world(context, [
			{ name: "@earendil-works/p4-automations", facet: automationsServer },
			{ name: "test-automation-handler", facet: handler },
			{ name: "test-automation-deliverer", facet: deliverer },
		]);
		try {
			const timers = await running.host.get(AutomationTimers, {}, context);
			const inbox = await running.host.get(AutomationInbox, {}, context);
			const outbox = await running.host.get(AutomationOutbox, {}, context);
			const pump = await running.host.get(AutomationPump, {}, context);
			await timers.schedule(
				{ source: "calendar", timerId: "reminder-1", kind: "timer.reminder", payload: "stand up", dueAt: 100 },
				context,
			);
			const result = await pump.runOnce(
				{
					workerId: "pump-a",
					now: 100,
					timerLeaseMs: 1_000,
					eventLeaseMs: 1_000,
					deliveryLeaseMs: 1_000,
					retryDelayMs: 100,
					timerLimit: 10,
				},
				context,
			);
			assert.equal(result.promoted, 1);
			assert.equal(result.event?.status, "completed");
			assert.equal(result.delivery?.status, "sent");
			assert.deepEqual(delivered, ["stand up"]);
			assert.equal((await inbox.events.of.page({ status: "completed" }, 10, context)).items.length, 1);
			assert.equal((await outbox.items.of.page({ status: "sent" }, 10, context)).items.length, 1);
		} finally {
			await running.close(context);
		}
	});
});
