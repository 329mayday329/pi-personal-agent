// The memory store persists scoped values and replaces them without losing their identity.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/p4/v1";
import { world } from "../../things/test/world.ts";
import automationsServer from "../server.ts";
import { AutomationMemory } from "../memory-contract.ts";

describe("the always-on memory store", () => {
	it("upserts values by scope and key and removes them durably", async () => {
		const running = await world(context, [{ name: "@earendil-works/p4-automations", facet: automationsServer }]);
		try {
			const memory = await running.host.get(AutomationMemory, {}, context);
			assert.equal(await memory.get({ scope: "session-1", key: "last-commit" }, context), null);

			const first = await memory.put(
				{ scope: "session-1", key: "last-commit", value: "abc", updatedAt: 100 },
				context,
			);
			const replaced = await memory.put(
				{ scope: "session-1", key: "last-commit", value: "def", updatedAt: 200 },
				context,
			);
			assert.equal(replaced.id, first.id);
			assert.equal(replaced.value, "def");
			assert.equal((await memory.get({ scope: "session-1", key: "last-commit" }, context))?.updatedAt, 200);
			assert.equal((await memory.entries.of.page({ scope: "session-1" }, 10, context)).items.length, 1);
			assert.equal((await memory.entries.of.page({ scope: "session-2" }, 10, context)).items.length, 0);

			assert.equal((await memory.remove({ scope: "session-1", key: "last-commit" }, context))?.value, "def");
			assert.equal(await memory.get({ scope: "session-1", key: "last-commit" }, context), null);
			assert.equal(await memory.remove({ scope: "session-1", key: "last-commit" }, context), null);
		} finally {
			await running.close(context);
		}
	});
});
