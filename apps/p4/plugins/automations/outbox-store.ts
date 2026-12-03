// The SQLite-backed notification outbox and its single delivery lease.

import {
	and,
	defineTable,
	eq,
	int,
	invalid,
	lte,
	opt,
	or,
	query,
	str,
	type FacetHost,
	type P4Principal,
	type TableOf,
	type Tx,
} from "@earendil-works/p4/v1";
import {
	AutomationOutbox,
	AutomationOutboxStatus,
	type AutomationOutboxItem,
} from "./outbox-contract.ts";

/** A stored outbox row. */
const Items = defineTable("automations.outbox", {
	version: 1,
	columns: {
		id: str(),
		destination: str(),
		dedupeKey: str(),
		payload: str(),
		status: str(),
		attempts: int(),
		availableAt: int(),
		claimedBy: opt(str()),
		claimedAt: opt(int()),
		sentAt: opt(int()),
		lastError: opt(str()),
	},
	key: ["id"],
	indexes: {
		by_dedupe: ["destination", "dedupeKey"],
		by_ready: ["status", "availableAt"],
	},
});

/** The one row that grants the outbox delivery lease. */
const Lease = defineTable("automations.outbox-lease", {
	version: 1,
	columns: { id: str(), workerId: str(), until: int() },
	key: ["id"],
});

/** The fixed key of the one delivery lease row. */
const LEASE_ID = "delivery";

/** Serves the durable notification outbox on a p4 server host. */
export function serveAutomationOutbox(host: FacetHost<P4Principal>): void {
	host.serve(AutomationOutbox, (_params, self) => {
		const items = self.table(Items);
		const lease = self.table(Lease);
		return {
			items: self.queries(
				items,
				{
					map: itemOf,
					reads: [
						"id",
						"destination",
						"dedupeKey",
						"payload",
						"status",
						"attempts",
						"availableAt",
						"claimedBy",
						"claimedAt",
						"sentAt",
						"lastError",
					],
				},
				{
					of: ({ status }: { readonly status: AutomationOutboxStatus | undefined }) =>
						status === undefined ? query(Items) : query(Items).where((item) => eq(item.status, status)),
				},
			),
			enqueue: async ({ destination, dedupeKey, payload, availableAt }, context) => {
				const id = crypto.randomUUID();
				return self.tx(async (tx) => {
					const existing = await existingItem(tx, items, destination, dedupeKey);
					if (existing !== undefined) return itemOf(existing);
					const row = {
						id,
						destination,
						dedupeKey,
						payload,
						status: "pending",
						attempts: 0,
						availableAt,
						claimedBy: undefined,
						claimedAt: undefined,
						sentAt: undefined,
						lastError: undefined,
					} as const;
					tx.put(items, row);
					return itemOf(row);
				}, context);
			},
			claim: async ({ workerId, now, leaseMs }, context) =>
				self.tx(async (tx) => {
					const currentLease = await tx.get(lease, { id: LEASE_ID });
					if (currentLease !== undefined && currentLease.workerId !== workerId && currentLease.until > now)
						return null;
					const ready = query(Items)
						.where((item) =>
							or(
								and(eq(item.status, "pending"), lte(item.availableAt, now)),
								and(eq(item.status, "processing"), lte(item.claimedAt, now - leaseMs)),
							),
						)
						.orderBy((item) => item.availableAt, "asc");
					const next = (await tx.page(items, ready, 1)).items[0];
					if (next === undefined) return null;
					tx.put(lease, { id: LEASE_ID, workerId, until: now + leaseMs });
					tx.update(items, { id: next.id }, {
						status: "processing",
						attempts: next.attempts + 1,
						claimedBy: workerId,
						claimedAt: now,
						lastError: undefined,
					});
					return itemOf({
						...next,
						status: "processing",
						attempts: next.attempts + 1,
						claimedBy: workerId,
						claimedAt: now,
						lastError: undefined,
					});
				}, context),
			complete: ({ workerId, itemId, sentAt }, context) =>
				self.tx(async (tx) => {
					const item = await claimedItem(tx, items, itemId, workerId);
					tx.update(items, { id: itemId }, { status: "sent", sentAt });
					return itemOf({ ...item, status: "sent", sentAt });
				}, context),
			fail: ({ workerId, itemId, availableAt, error }, context) =>
				self.tx(async (tx) => {
					const item = await claimedItem(tx, items, itemId, workerId);
					tx.update(items, { id: itemId }, { status: "pending", availableAt, lastError: error });
					return itemOf({ ...item, status: "pending", availableAt, lastError: error });
				}, context),
			unlock: ({ workerId }, context) =>
				self.tx(async (tx) => {
					const currentLease = await tx.get(lease, { id: LEASE_ID });
					if (currentLease?.workerId === workerId) tx.delete(lease, { id: LEASE_ID });
					return null;
				}, context),
		};
	});
}

/** Finds an outbox item by destination and its idempotency key. */
async function existingItem(
	tx: Tx,
	items: TableOf<typeof Items>,
	destination: string,
	dedupeKey: string,
): Promise<StoredItem | undefined> {
	const found = await tx.page(
		items,
		query(Items).where((item) => and(eq(item.destination, destination), eq(item.dedupeKey, dedupeKey))),
		1,
	);
	return found.items[0];
}

/** Reads an outbox item that this worker currently owns. */
async function claimedItem(
	tx: Tx,
	items: TableOf<typeof Items>,
	itemId: string,
	workerId: string,
): Promise<StoredItem> {
	const item = await tx.get(items, { id: itemId });
	if (item === undefined || item.status !== "processing" || item.claimedBy !== workerId) {
		throw invalid("args", `automations: worker ${workerId} does not own outbox item ${itemId}`);
	}
	return item;
}

/** The table row shape. */
type StoredItem = {
	readonly id: string;
	readonly destination: string;
	readonly dedupeKey: string;
	readonly payload: string;
	readonly status: string;
	readonly attempts: number;
	readonly availableAt: number;
	readonly claimedBy?: string;
	readonly claimedAt?: number;
	readonly sentAt?: number;
	readonly lastError?: string;
};

/** Maps a stored outbox row to the public contract. */
function itemOf(item: StoredItem): AutomationOutboxItem {
	return {
		id: item.id,
		destination: item.destination,
		dedupeKey: item.dedupeKey,
		payload: item.payload,
		// The table stores status as text; every writer in this object uses the contract's three values.
		status: item.status as AutomationOutboxStatus,
		attempts: item.attempts,
		availableAt: item.availableAt,
		...(item.claimedBy === undefined ? {} : { claimedBy: item.claimedBy }),
		...(item.claimedAt === undefined ? {} : { claimedAt: item.claimedAt }),
		...(item.sentAt === undefined ? {} : { sentAt: item.sentAt }),
		...(item.lastError === undefined ? {} : { lastError: item.lastError }),
	};
}
