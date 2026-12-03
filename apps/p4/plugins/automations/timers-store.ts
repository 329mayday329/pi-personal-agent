// The SQLite-backed timer store and its scheduler lease.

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
	AutomationTimerStatus,
	AutomationTimers,
	type AutomationTimer as Timer,
} from "./timers-contract.ts";

/** A stored timer row. */
const Timers = defineTable("automations.timers", {
	version: 1,
	columns: {
		id: str(),
		source: str(),
		timerId: str(),
		kind: str(),
		payload: str(),
		status: str(),
		attempts: int(),
		dueAt: int(),
		claimedBy: opt(str()),
		claimedAt: opt(int()),
		firedAt: opt(int()),
		lastError: opt(str()),
	},
	key: ["id"],
	indexes: {
		by_source: ["source", "timerId"],
		by_due: ["status", "dueAt"],
	},
});

/** The one row that grants the timer scheduler lease. */
const Lease = defineTable("automations.timer-lease", {
	version: 1,
	columns: { id: str(), workerId: str(), until: int() },
	key: ["id"],
});

/** The fixed key of the one scheduler lease row. */
const LEASE_ID = "scheduler";

/** Serves the durable timer store on a p4 server host. */
export function serveAutomationTimers(host: FacetHost<P4Principal>): void {
	host.serve(AutomationTimers, (_params, self) => {
		const timers = self.table(Timers);
		const lease = self.table(Lease);
		return {
			timers: self.queries(
				timers,
				{
					map: timerOf,
					reads: [
						"id",
						"source",
						"timerId",
						"kind",
						"payload",
						"status",
						"attempts",
						"dueAt",
						"claimedBy",
						"claimedAt",
						"firedAt",
						"lastError",
					],
				},
				{
					of: ({ status }: { readonly status: AutomationTimerStatus | undefined }) =>
						status === undefined ? query(Timers) : query(Timers).where((timer) => eq(timer.status, status)),
				},
			),
			schedule: async ({ source, timerId, kind, payload, dueAt }, context) => {
				const id = crypto.randomUUID();
				return self.tx(async (tx) => {
					const existing = await existingTimer(tx, timers, source, timerId);
					if (existing !== undefined) return timerOf(existing);
					const row = {
						id,
						source,
						timerId,
						kind,
						payload,
						status: "pending",
						attempts: 0,
						dueAt,
						claimedBy: undefined,
						claimedAt: undefined,
						firedAt: undefined,
						lastError: undefined,
					} as const;
					tx.put(timers, row);
					return timerOf(row);
				}, context);
			},
			claimDue: async ({ workerId, now, leaseMs }, context) =>
				self.tx(async (tx) => {
					const currentLease = await tx.get(lease, { id: LEASE_ID });
					if (currentLease !== undefined && currentLease.workerId !== workerId && currentLease.until > now)
						return null;
					const due = query(Timers)
						.where((timer) =>
							or(
								and(eq(timer.status, "pending"), lte(timer.dueAt, now)),
								and(eq(timer.status, "processing"), lte(timer.claimedAt, now - leaseMs)),
							),
						)
						.orderBy((timer) => timer.dueAt, "asc");
					const next = (await tx.page(timers, due, 1)).items[0];
					if (next === undefined) return null;
					tx.put(lease, { id: LEASE_ID, workerId, until: now + leaseMs });
					tx.update(timers, { id: next.id }, {
						status: "processing",
						attempts: next.attempts + 1,
						claimedBy: workerId,
						claimedAt: now,
						lastError: undefined,
					});
					return timerOf({
						...next,
						status: "processing",
						attempts: next.attempts + 1,
						claimedBy: workerId,
						claimedAt: now,
						lastError: undefined,
					});
				}, context),
			complete: ({ workerId, timerId, firedAt }, context) =>
				self.tx(async (tx) => {
					const timer = await claimedTimer(tx, timers, timerId, workerId);
					tx.update(timers, { id: timer.id }, { status: "fired", firedAt });
					return timerOf({ ...timer, status: "fired", firedAt });
				}, context),
			fail: ({ workerId, timerId, dueAt, error }, context) =>
				self.tx(async (tx) => {
					const timer = await claimedTimer(tx, timers, timerId, workerId);
					tx.update(timers, { id: timer.id }, { status: "pending", dueAt, lastError: error });
					return timerOf({ ...timer, status: "pending", dueAt, lastError: error });
				}, context),
			cancel: ({ source, timerId }, context) =>
				self.tx(async (tx) => {
					const timer = await existingTimer(tx, timers, source, timerId);
					if (timer === undefined) return null;
					if (timer.status === "fired" || timer.status === "cancelled") return timerOf(timer);
					if (timer.status === "processing")
						throw invalid("args", `automations: timer ${timerId} is being processed`);
					tx.update(timers, { id: timer.id }, { status: "cancelled" });
					return timerOf({ ...timer, status: "cancelled" });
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

/** Finds the timer already accepted from one source identity. */
async function existingTimer(
	tx: Tx,
	timers: TableOf<typeof Timers>,
	source: string,
	timerId: string,
): Promise<StoredTimer | undefined> {
	const found = await tx.page(
		timers,
		query(Timers).where((timer) => and(eq(timer.source, source), eq(timer.timerId, timerId))),
		1,
	);
	return found.items[0];
}

/** Reads a timer that this worker currently owns. */
async function claimedTimer(
	tx: Tx,
	timers: TableOf<typeof Timers>,
	timerId: string,
	workerId: string,
): Promise<StoredTimer> {
	const timer = (await tx.page(timers, query(Timers).where((row) => eq(row.timerId, timerId)), 1)).items[0];
	if (timer === undefined || timer.status !== "processing" || timer.claimedBy !== workerId) {
		throw invalid("args", `automations: worker ${workerId} does not own timer ${timerId}`);
	}
	return timer;
}

/** The table row shape. */
type StoredTimer = {
	readonly id: string;
	readonly source: string;
	readonly timerId: string;
	readonly kind: string;
	readonly payload: string;
	readonly status: string;
	readonly attempts: number;
	readonly dueAt: number;
	readonly claimedBy?: string;
	readonly claimedAt?: number;
	readonly firedAt?: number;
	readonly lastError?: string;
};

/** Maps a stored row to the public timer contract. */
function timerOf(timer: StoredTimer): Timer {
	return {
		id: timer.id,
		source: timer.source,
		timerId: timer.timerId,
		kind: timer.kind,
		payload: timer.payload,
		// The table stores status as text; every writer in this object uses the contract's four values.
		status: timer.status as Timer["status"],
		attempts: timer.attempts,
		dueAt: timer.dueAt,
		...(timer.claimedBy === undefined ? {} : { claimedBy: timer.claimedBy }),
		...(timer.claimedAt === undefined ? {} : { claimedAt: timer.claimedAt }),
		...(timer.firedAt === undefined ? {} : { firedAt: timer.firedAt }),
		...(timer.lastError === undefined ? {} : { lastError: timer.lastError }),
	};
}
