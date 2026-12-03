// The SQLite-backed memory store for automation state.

import {
	and,
	defineTable,
	eq,
	int,
	query,
	str,
	type FacetHost,
	type P4Principal,
	type TableOf,
	type Tx,
} from "@earendil-works/p4/v1";
import { AutomationMemory, type AutomationMemoryEntry } from "./memory-contract.ts";

/** A stored memory row. */
const Memory = defineTable("automations.memory", {
	version: 1,
	columns: {
		id: str(),
		scope: str(),
		key: str(),
		value: str(),
		updatedAt: int(),
	},
	key: ["id"],
	indexes: { by_key: ["scope", "key"] },
});

/** Serves the durable memory store on a p4 server host. */
export function serveAutomationMemory(host: FacetHost<P4Principal>): void {
	host.serve(AutomationMemory, (_params, self) => {
		const memory = self.table(Memory);
		return {
			entries: self.queries(
				memory,
				{ map: memoryOf, reads: ["id", "scope", "key", "value", "updatedAt"] },
				{
					of: ({ scope }: { readonly scope: string | undefined }) =>
						scope === undefined ? query(Memory) : query(Memory).where((entry) => eq(entry.scope, scope)),
				},
			),
			put: async ({ scope, key, value, updatedAt }, context) =>
				self.tx(async (tx) => {
					const existing = await existingMemory(tx, memory, scope, key);
					if (existing === undefined) {
						const row = { id: crypto.randomUUID(), scope, key, value, updatedAt };
						tx.put(memory, row);
						return memoryOf(row);
					}
					tx.update(memory, { id: existing.id }, { value, updatedAt });
					return memoryOf({ ...existing, value, updatedAt });
				}, context),
			get: ({ scope, key }, context) =>
				self.tx(async (tx) => {
					const existing = await existingMemory(tx, memory, scope, key);
					return existing === undefined ? null : memoryOf(existing);
				}, context),
			remove: ({ scope, key }, context) =>
				self.tx(async (tx) => {
					const existing = await existingMemory(tx, memory, scope, key);
					if (existing === undefined) return null;
					tx.delete(memory, { id: existing.id });
					return memoryOf(existing);
				}, context),
		};
	});
}

/** Finds the memory value addressed by `scope` and `key`. */
async function existingMemory(
	tx: Tx,
	memory: TableOf<typeof Memory>,
	scope: string,
	key: string,
): Promise<StoredMemory | undefined> {
	const found = await tx.page(
		memory,
		query(Memory).where((entry) => and(eq(entry.scope, scope), eq(entry.key, key))),
		1,
	);
	return found.items[0];
}

/** The table row shape. */
type StoredMemory = {
	readonly id: string;
	readonly scope: string;
	readonly key: string;
	readonly value: string;
	readonly updatedAt: number;
};

/** Maps a stored row to the public memory contract. */
function memoryOf(memory: StoredMemory): AutomationMemoryEntry {
	return {
		id: memory.id,
		scope: memory.scope,
		key: memory.key,
		value: memory.value,
		updatedAt: memory.updatedAt,
	};
}
