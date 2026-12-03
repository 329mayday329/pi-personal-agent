// The timer store deduplicates schedules, claims due work, supports retries, and allows cancellation.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/p4/v1";
import { world } from "../../things/test/world.ts";
import { AutomationTimers } from "../timers-contract.ts";
import automationsServer from "../server.ts";

describe("the always-on timer store", () => {
	it("deduplicates schedules and claims due timers for one scheduler", async () => {
		const running = await world(context, [{ name: "@earendil-works/p4-automations", facet: automationsServer }]);
		try {
			const timers = await running.host.get(AutomationTimers, {}, context);
			const draft = { source: "test", timerId: "timer-1", kind: "wake", payload: "first", dueAt: 100 };
			const first = await timers.schedule(draft, context);
			const duplicate = await timers.schedule({ ...draft, payload: "duplicate" }, context);
			assert.equal(duplicate.id, first.id);
			assert.equal(duplicate.payload, "first");
			assert.equal(await timers.claimDue({ workerId: "scheduler-a", now: 99, leaseMs: 1_000 }, context), null);

			const claimed = await timers.claimDue({ workerId: "scheduler-a", now: 100, leaseMs: 1_000 }, context);
			assert.equal(claimed?.id, first.id);
			assert.equal(claimed?.status, "processing");
			assert.equal(claimed?.attempts, 1);
			assert.equal(
				await timers.claimDue({ workerId: "scheduler-b", now: 200, leaseMs: 1_000 }, context),
				null,
			);

			const fired = await timers.complete({ workerId: "scheduler-a", timerId: first.timerId, firedAt: 250 }, context);
			assert.equal(fired.status, "fired");
			await timers.unlock({ workerId: "scheduler-a" }, context);
		} finally {
			await running.close(context);
		}
	});

	it("returns failed timers to the pending queue and cancels future timers", async () => {
		const running = await world(context, [{ name: "@earendil-works/p4-automations", facet: automationsServer }]);
		try {
			const timers = await running.host.get(AutomationTimers, {}, context);
			const retry = await timers.schedule(
				{ source: "test", timerId: "retry-1", kind: "wake", payload: "retry", dueAt: 100 },
				context,
			);
			await timers.claimDue({ workerId: "scheduler-a", now: 100, leaseMs: 1_000 }, context);
			const failed = await timers.fail(
				{ workerId: "scheduler-a", timerId: retry.timerId, dueAt: 500, error: "temporary" },
				context,
			);
			assert.equal(failed.status, "pending");
			assert.equal(failed.dueAt, 500);
			assert.equal(await timers.claimDue({ workerId: "scheduler-a", now: 499, leaseMs: 1_000 }, context), null);
			assert.equal((await timers.claimDue({ workerId: "scheduler-a", now: 500, leaseMs: 1_000 }, context))?.id, retry.id);

			await timers.fail(
				{ workerId: "scheduler-a", timerId: retry.timerId, dueAt: 700, error: "cancelled by test" },
				context,
			);
			await timers.unlock({ workerId: "scheduler-a" }, context);
			const cancelled = await timers.cancel({ source: "test", timerId: retry.timerId }, context);
			assert.equal(cancelled?.status, "cancelled");
			assert.equal(await timers.cancel({ source: "test", timerId: "missing" }, context), null);
		} finally {
			await running.close(context);
		}
	});

	it("reclaims a timer after its scheduler lease expires", async () => {
		const running = await world(context, [{ name: "@earendil-works/p4-automations", facet: automationsServer }]);
		try {
			const timers = await running.host.get(AutomationTimers, {}, context);
			const timer = await timers.schedule(
				{ source: "test", timerId: "lease-1", kind: "wake", payload: "lease", dueAt: 100 },
				context,
			);
			await timers.claimDue({ workerId: "scheduler-a", now: 100, leaseMs: 10 }, context);
			assert.equal(await timers.claimDue({ workerId: "scheduler-b", now: 105, leaseMs: 10 }, context), null);
			const reclaimed = await timers.claimDue({ workerId: "scheduler-b", now: 111, leaseMs: 10 }, context);
			assert.equal(reclaimed?.id, timer.id);
			assert.equal(reclaimed?.claimedBy, "scheduler-b");
			assert.equal(reclaimed?.attempts, 2);
		} finally {
			await running.close(context);
		}
	});
});
