// The scheduler promotes due timers into the durable event inbox exactly once.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/p4/v1";
import { world } from "../../things/test/world.ts";
import { AutomationInbox } from "../contract.ts";
import automationsServer from "../server.ts";
import { AutomationScheduler } from "../scheduler-contract.ts";
import { AutomationTimers } from "../timers-contract.ts";

describe("the always-on timer scheduler", () => {
	it("promotes due timers into the inbox and leaves them fired", async () => {
		const running = await world(context, [{ name: "@earendil-works/p4-automations", facet: automationsServer }]);
		try {
			const scheduler = await running.host.get(AutomationScheduler, {}, context);
			const timers = await running.host.get(AutomationTimers, {}, context);
			const inbox = await running.host.get(AutomationInbox, {}, context);
			const timer = await timers.schedule(
				{ source: "test", timerId: "promote-1", kind: "repo.commit", payload: "commit", dueAt: 100 },
				context,
			);

			assert.equal(
				await scheduler.tick(
					{ workerId: "scheduler-a", now: 99, leaseMs: 1_000, retryDelayMs: 100, limit: 10 },
					context,
				),
				0,
			);
			assert.equal(
				await scheduler.tick(
					{ workerId: "scheduler-a", now: 100, leaseMs: 1_000, retryDelayMs: 100, limit: 10 },
					context,
				),
				1,
			);

			const events = await inbox.events.of.page({}, 10, context);
			assert.equal(events.items.length, 1);
			assert.equal(events.items[0]?.source, "timer");
			assert.equal(events.items[0]?.sourceId, timer.id);
			assert.equal(events.items[0]?.kind, "repo.commit");
			assert.equal((await timers.timers.of.page({ status: "fired" }, 10, context)).items.length, 1);
			assert.equal(
				await scheduler.tick(
					{ workerId: "scheduler-a", now: 200, leaseMs: 1_000, retryDelayMs: 100, limit: 10 },
					context,
				),
				0,
			);
		} finally {
			await running.close(context);
		}
	});
});
