// The SQLite-backed permission policies and deferred approvals.

import {
	and,
	defineTable,
	eq,
	int,
	invalid,
	opt,
	query,
	str,
	type FacetHost,
	type P4Principal,
	type TableOf,
	type Tx,
} from "@earendil-works/p4/v1";
import {
	AutomationPermissionDecision,
	AutomationPermissions,
	type AutomationApproval,
	type AutomationApprovalStatus,
	type AutomationPermission,
} from "./permissions-contract.ts";

/** A stored permission policy row. */
const Policies = defineTable("automations.permissions", {
	version: 1,
	columns: {
		id: str(),
		scope: str(),
		action: str(),
		decision: str(),
		updatedAt: int(),
	},
	key: ["id"],
	indexes: { by_key: ["scope", "action"] },
});

/** A stored deferred approval row. */
const Approvals = defineTable("automations.approvals", {
	version: 1,
	columns: {
		id: str(),
		scope: str(),
		requestId: str(),
		action: str(),
		request: str(),
		status: str(),
		requestedAt: int(),
		resolvedAt: opt(int()),
	},
	key: ["id"],
	indexes: {
		by_request: ["scope", "requestId"],
		by_status: ["status", "requestedAt"],
	},
});

/** Serves durable permission policies and approvals on a p4 server host. */
export function serveAutomationPermissions(host: FacetHost<P4Principal>): void {
	host.serve(AutomationPermissions, (_params, self) => {
		const policies = self.table(Policies);
		const approvals = self.table(Approvals);
		return {
			policies: self.queries(
				policies,
				{ map: policyOf, reads: ["id", "scope", "action", "decision", "updatedAt"] },
				{
					of: ({ scope }: { readonly scope: string | undefined }) =>
						scope === undefined ? query(Policies) : query(Policies).where((policy) => eq(policy.scope, scope)),
				},
			),
			approvals: self.queries(
				approvals,
				{
					map: approvalOf,
					reads: ["id", "scope", "requestId", "action", "request", "status", "requestedAt", "resolvedAt"],
				},
				{
					of: ({ status }: { readonly status: AutomationApprovalStatus | undefined }) =>
						status === undefined ? query(Approvals) : query(Approvals).where((approval) => eq(approval.status, status)),
				},
			),
			setPolicy: async ({ scope, action, decision, updatedAt }, context) =>
				self.tx(async (tx) => {
					const existing = await existingPolicy(tx, policies, scope, action);
					if (existing === undefined) {
						const row = { id: crypto.randomUUID(), scope, action, decision, updatedAt };
						tx.put(policies, row);
						return policyOf(row);
					}
					tx.update(policies, { id: existing.id }, { decision, updatedAt });
					return policyOf({ ...existing, decision, updatedAt });
				}, context),
			getPolicy: ({ scope, action }, context) =>
				self.tx(async (tx) => {
					const policy = await existingPolicy(tx, policies, scope, action);
					return policy === undefined ? null : policyOf(policy);
				}, context),
			requestApproval: async ({ scope, requestId, action, request, requestedAt }, context) =>
				self.tx(async (tx) => {
					const existing = await existingApproval(tx, approvals, scope, requestId);
					if (existing !== undefined) return approvalOf(existing);
					const row = {
						id: crypto.randomUUID(),
						scope,
						requestId,
						action,
						request,
						status: "pending",
						requestedAt,
						resolvedAt: undefined,
					} as const;
					tx.put(approvals, row);
					return approvalOf(row);
				}, context),
			getApproval: ({ scope, requestId }, context) =>
				self.tx(async (tx) => {
					const approval = await existingApproval(tx, approvals, scope, requestId);
					return approval === undefined ? null : approvalOf(approval);
				}, context),
			resolveApproval: ({ approvalId, status, resolvedAt }, context) =>
				self.tx(async (tx) => {
					const approval = await tx.get(approvals, { id: approvalId });
					if (approval === undefined) throw invalid("args", `automations: no approval ${approvalId}`);
					if (approval.status !== "pending") return approvalOf(approval);
					tx.update(approvals, { id: approvalId }, { status, resolvedAt });
					return approvalOf({ ...approval, status, resolvedAt });
				}, context),
		};
	});
}

/** Finds a policy addressed by `scope` and `action`. */
async function existingPolicy(
	tx: Tx,
	policies: TableOf<typeof Policies>,
	scope: string,
	action: string,
): Promise<StoredPolicy | undefined> {
	const found = await tx.page(
		policies,
		query(Policies).where((policy) => and(eq(policy.scope, scope), eq(policy.action, action))),
		1,
	);
	return found.items[0];
}

/** Finds an approval addressed by `scope` and `requestId`. */
async function existingApproval(
	tx: Tx,
	approvals: TableOf<typeof Approvals>,
	scope: string,
	requestId: string,
): Promise<StoredApproval | undefined> {
	const found = await tx.page(
		approvals,
		query(Approvals).where((approval) => and(eq(approval.scope, scope), eq(approval.requestId, requestId))),
		1,
	);
	return found.items[0];
}

/** The permission table row shape. */
type StoredPolicy = {
	readonly id: string;
	readonly scope: string;
	readonly action: string;
	readonly decision: string;
	readonly updatedAt: number;
};

/** The approval table row shape. */
type StoredApproval = {
	readonly id: string;
	readonly scope: string;
	readonly requestId: string;
	readonly action: string;
	readonly request: string;
	readonly status: string;
	readonly requestedAt: number;
	readonly resolvedAt?: number;
};

/** Maps a stored policy row to the public contract. */
function policyOf(policy: StoredPolicy): AutomationPermission {
	return {
		id: policy.id,
		scope: policy.scope,
		action: policy.action,
		// The table stores decision as text; all writes use the contract's policy decisions.
		decision: policy.decision as AutomationPermissionDecision,
		updatedAt: policy.updatedAt,
	};
}

/** Maps a stored approval row to the public contract. */
function approvalOf(approval: StoredApproval): AutomationApproval {
	return {
		id: approval.id,
		scope: approval.scope,
		requestId: approval.requestId,
		action: approval.action,
		request: approval.request,
		// The table stores status as text; all writes use the contract's approval states.
		status: approval.status as AutomationApproval["status"],
		requestedAt: approval.requestedAt,
		...(approval.resolvedAt === undefined ? {} : { resolvedAt: approval.resolvedAt }),
	};
}
