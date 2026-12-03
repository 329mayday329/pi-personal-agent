// The SQLite-backed event inbox and its single-consumer lease.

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
	AutomationEventStatus,
	AutomationInbox,
	type AutomationEvent as Event,
} from "./contract.ts";

/** A stored event row. */
const Events = defineTable("automations.events", {
	version: 1,
	columns: {
		id: str(),
		source: str(),
		sourceId: str(),
		kind: str(),
		payload: str(),
		status: str(),
		attempts: int(),
		availableAt: int(),
		claimedBy: opt(str()),
		claimedAt: opt(int()),
		finishedAt: opt(int()),
		lastError: opt(str()),
	},
	key: ["id"],
	indexes: {
		by_source: ["source", "sourceId"],
		by_ready: ["status", "availableAt"],
	},
});

/** The one row that grants the inbox consumer lease. */
const Lease = defineTable("automations.lease", {
	version: 1,
	columns: { id: str(), workerId: str(), until: int() },
	key: ["id"],
});

/** The fixed key of the one consumer lease row. */
const LEASE_ID = "consumer";

/** Serves the durable event inbox on a p4 server host. */
export function serveAutomationInbox(host: FacetHost<P4Principal>): void {
	host.serve(AutomationInbox, (_params, self) => {
		const events = self.table(Events);
		const lease = self.table(Lease);
		return {
			events: self.queries(
				events,
				{
					map: eventOf,
					reads: [
						"id",
						"source",
						"sourceId",
						"kind",
						"payload",
						"status",
						"attempts",
						"availableAt",
						"claimedBy",
						"claimedAt",
						"finishedAt",
						"lastError",
					],
				},
				{
					of: ({ status }: { readonly status: AutomationEventStatus | undefined }) =>
						status === undefined ? query(Events) : query(Events).where((event) => eq(event.status, status)),
				},
			),
			enqueue: async ({ source, sourceId, kind, payload, availableAt }, context) => {
				const id = crypto.randomUUID();
				return self.tx(async (tx) => {
					const existing = await existingEvent(tx, events, source, sourceId);
					if (existing !== undefined) return eventOf(existing);
					const row = {
						id,
						source,
						sourceId,
						kind,
						payload,
						status: "pending",
						attempts: 0,
						availableAt,
						claimedBy: undefined,
						claimedAt: undefined,
						finishedAt: undefined,
						lastError: undefined,
					} as const;
					tx.put(events, row);
					return eventOf(row);
				}, context);
			},
			claim: async ({ workerId, now, leaseMs }, context) =>
				self.tx(async (tx) => {
					const currentLease = await tx.get(lease, { id: LEASE_ID });
					if (currentLease !== undefined && currentLease.workerId !== workerId && currentLease.until > now) return null;
					const ready = query(Events)
						.where((event) =>
							or(
								and(eq(event.status, "pending"), lte(event.availableAt, now)),
								and(eq(event.status, "processing"), lte(event.claimedAt, now - leaseMs)),
							),
						)
						.orderBy((event) => event.availableAt, "asc");
					const next = (await tx.page(events, ready, 1)).items[0];
					if (next === undefined) return null;
					tx.put(lease, { id: LEASE_ID, workerId, until: now + leaseMs });
					tx.update(events, { id: next.id }, {
						status: "processing",
						attempts: next.attempts + 1,
						claimedBy: workerId,
						claimedAt: now,
						lastError: undefined,
					});
					return eventOf({
						...next,
						status: "processing",
						attempts: next.attempts + 1,
						claimedBy: workerId,
						claimedAt: now,
						lastError: undefined,
					});
				}, context),
			complete: ({ workerId, eventId, finishedAt }, context) =>
				self.tx(async (tx) => {
					const event = await claimedEvent(tx, events, eventId, workerId);
					tx.update(events, { id: eventId }, { status: "completed", finishedAt });
					return eventOf({ ...event, status: "completed", finishedAt });
				}, context),
			fail: ({ workerId, eventId, availableAt, error }, context) =>
				self.tx(async (tx) => {
					const event = await claimedEvent(tx, events, eventId, workerId);
					tx.update(events, { id: eventId }, { status: "pending", availableAt, lastError: error });
					return eventOf({ ...event, status: "pending", availableAt, lastError: error });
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

/** Finds the event already accepted from one source identity. */
async function existingEvent(
	tx: Tx,
	events: TableOf<typeof Events>,
	source: string,
	sourceId: string,
): Promise<StoredEvent | undefined> {
	const found = await tx.page(
		events,
		query(Events).where((event) => and(eq(event.source, source), eq(event.sourceId, sourceId))),
		1,
	);
	return found.items[0];
}

/** Reads an event that this worker currently owns. */
async function claimedEvent(
	tx: Tx,
	events: TableOf<typeof Events>,
	eventId: string,
	workerId: string,
): Promise<StoredEvent> {
	const event = await tx.get(events, { id: eventId });
	if (event === undefined || event.status !== "processing" || event.claimedBy !== workerId) {
		throw invalid("args", `automations: worker ${workerId} does not own event ${eventId}`);
	}
	return event;
}

/** The table row shape. */
type StoredEvent = {
	readonly id: string;
	readonly source: string;
	readonly sourceId: string;
	readonly kind: string;
	readonly payload: string;
	readonly status: string;
	readonly attempts: number;
	readonly availableAt: number;
	readonly claimedBy?: string;
	readonly claimedAt?: number;
	readonly finishedAt?: number;
	readonly lastError?: string;
};

/** Maps a stored row to the public event contract. */
function eventOf(event: StoredEvent): Event {
	return {
		id: event.id,
		source: event.source,
		sourceId: event.sourceId,
		kind: event.kind,
		payload: event.payload,
		// The table stores status as text; every writer in this object uses the contract's three values.
		status: event.status as Event["status"],
		attempts: event.attempts,
		availableAt: event.availableAt,
		...(event.claimedBy === undefined ? {} : { claimedBy: event.claimedBy }),
		...(event.claimedAt === undefined ? {} : { claimedAt: event.claimedAt }),
		...(event.finishedAt === undefined ? {} : { finishedAt: event.finishedAt }),
		...(event.lastError === undefined ? {} : { lastError: event.lastError }),
	};
}
