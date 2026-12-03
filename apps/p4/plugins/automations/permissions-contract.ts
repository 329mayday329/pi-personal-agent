// The durable permission and deferred-approval contract for always-on automations.

import { int, local, method, nul, obj, oneOf, opt, queries, str, type Static, union } from "@earendil-works/p4/v1";

/** The policy decision for an automation action. */
export const AutomationPermissionDecision = oneOf("allow", "ask", "deny");

/** The policy decision for an automation action. */
export type AutomationPermissionDecision = Static<typeof AutomationPermissionDecision>;

/** A durable permission policy addressed by scope and action. */
export const AutomationPermission = obj({
	id: str(),
	scope: str(),
	action: str(),
	decision: AutomationPermissionDecision,
	updatedAt: int(),
});

/** A durable permission policy addressed by scope and action. */
export type AutomationPermission = Static<typeof AutomationPermission>;

/** The lifecycle state of a deferred approval. */
export const AutomationApprovalStatus = oneOf("pending", "approved", "denied");

/** The lifecycle state of a deferred approval. */
export type AutomationApprovalStatus = Static<typeof AutomationApprovalStatus>;

/** A durable approval request that can survive a process restart. */
export const AutomationApproval = obj({
	id: str(),
	scope: str(),
	requestId: str(),
	action: str(),
	request: str(),
	status: AutomationApprovalStatus,
	requestedAt: int(),
	resolvedAt: opt(int()),
});

/** The status of a deferred approval. */
export type AutomationApproval = Static<typeof AutomationApproval>;

/** The durable permission policies and deferred approvals. */
export const AutomationPermissions = local("automations.permissions", {
	version: 1,
	params: {},
	members: {
		policies: queries(AutomationPermission, { of: obj({ scope: opt(str()) }) }),
		approvals: queries(AutomationApproval, { of: obj({ status: opt(AutomationApprovalStatus) }) }),
		setPolicy: method(
			obj({ scope: str(), action: str(), decision: AutomationPermissionDecision, updatedAt: int() }),
			AutomationPermission,
		),
		getPolicy: method(obj({ scope: str(), action: str() }), union([AutomationPermission, nul()])),
		requestApproval: method(
			obj({ scope: str(), requestId: str(), action: str(), request: str(), requestedAt: int() }),
			AutomationApproval,
		),
		getApproval: method(obj({ scope: str(), requestId: str() }), union([AutomationApproval, nul()])),
		resolveApproval: method(
			obj({ approvalId: str(), status: oneOf("approved", "denied"), resolvedAt: int() }),
			AutomationApproval,
		),
	},
});
