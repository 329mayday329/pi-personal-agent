// Stores one-time approvals and the exact calendar action ready for a worker.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { type CalendarAction, calendarPreview, calendarSummary } from "./calendar-action.ts";
import type { EventClaim } from "./event-inbox.ts";
import type { NotificationOutbox } from "./notification-outbox.ts";

const DECISION_TTL_MS = 24 * 60 * 60 * 1000;
const EXECUTION_LEASE_MS = 180_000;

type ApprovalStatus = "pending" | "approved" | "executing" | "completed" | "rejected" | "expired" | "uncertain" | "revoked";
type TerminalStatus = "completed" | "rejected" | "expired" | "uncertain" | "revoked";
type Decision = "approve" | "reject";

export type Approval = {
	id: string;
	sessionId: string;
	eventId: string | null;
	traceId: string;
	action: CalendarAction;
	status: ApprovalStatus;
	expiresAt: number;
};

type ApprovalRow = {
	id: string;
	session_id: string;
	event_id: string | null;
	trace_id: string;
	action: string;
	status: ApprovalStatus;
	expires_at: number;
};

export type ActionClaim = { approval: Approval; lease: string };

export class ApprovalStore {
	readonly #db: DatabaseSync;
	readonly #outbox: NotificationOutbox;

	constructor(db: DatabaseSync, outbox: NotificationOutbox) {
		this.#db = db;
		this.#outbox = outbox;
		db.exec(`
			CREATE TABLE IF NOT EXISTS tool_approvals (
				id TEXT PRIMARY KEY, session_id TEXT NOT NULL, event_id TEXT UNIQUE, trace_id TEXT NOT NULL,
				action TEXT NOT NULL, status TEXT NOT NULL, expires_at INTEGER NOT NULL,
				lease TEXT, lease_expires_at INTEGER
			);
			CREATE INDEX IF NOT EXISTS tool_approval_status ON tool_approvals(status, expires_at);
		`);
	}

	request(sessionId: string, traceId: string, action: CalendarAction, now: number, claim?: EventClaim): Approval {
		return this.#transaction(() => {
			if (claim !== undefined) {
				const parked = this.#db.prepare(`
					UPDATE events SET status = 'awaiting_approval', lease = NULL, expires_at = NULL
					WHERE id = ? AND lease = ?
				`).run(claim.id, claim.lease);
				if (parked.changes === 0) throw new Error("event_claim_expired");
			}
			const id = randomUUID();
			const expiresAt = now + DECISION_TTL_MS;
			const eventId = claim?.id ?? null;
			this.#db.prepare(`
				INSERT INTO tool_approvals (id, session_id, event_id, trace_id, action, status, expires_at)
				VALUES (?, ?, ?, ?, ?, 'pending', ?)
			`).run(id, sessionId, eventId, traceId, JSON.stringify(action), expiresAt);
			this.#outbox.enqueue(`approval:${id}`, `等待批准创建日程 ${calendarPreview(action)}`, now);
			return { id, sessionId, eventId, traceId, action, status: "pending", expiresAt };
		});
	}

	recent(): Approval[] {
		return (this.#db.prepare("SELECT * FROM tool_approvals ORDER BY rowid DESC LIMIT 100").all() as ApprovalRow[])
			.map(approvalOf);
	}

	pendingCount(now: number): number {
		const row = this.#db.prepare("SELECT count(*) AS count FROM tool_approvals WHERE status = 'pending' AND expires_at > ?")
			.get(now) as { count: number };
		return row.count;
	}

	receipt(sessionId: string): string | undefined {
		const row = this.#db.prepare(`
			SELECT * FROM tool_approvals WHERE session_id = ?
				AND status IN ('completed', 'rejected', 'expired', 'uncertain', 'revoked')
			ORDER BY rowid DESC LIMIT 1
		`).get(sessionId) as ApprovalRow | undefined;
		if (row === undefined) return undefined;
		const approval = approvalOf(row);
		return receiptOf(approval.action, row.status as TerminalStatus);
	}

	decide(id: string, decision: Decision, now: number): Approval | undefined {
		return this.#transaction(() => {
			const row = this.#db.prepare("SELECT * FROM tool_approvals WHERE id = ?").get(id) as ApprovalRow | undefined;
			if (row === undefined) return undefined;
			const approval = approvalOf(row);
			if (approval.status !== "pending") return approval;
			if (now >= approval.expiresAt) {
				this.#settle(approval, "expired", now);
				return { ...approval, status: "expired" };
			}
			this.#outbox.acknowledge(`approval:${id}`, now);
			if (decision === "reject") {
				this.#settle(approval, "rejected", now);
				return { ...approval, status: "rejected" };
			}
			this.#db.prepare("UPDATE tool_approvals SET status = 'approved' WHERE id = ?").run(id);
			return { ...approval, status: "approved" };
		});
	}

	claim(now: number): ActionClaim | undefined {
		return this.#transaction(() => {
			const expired = this.#db.prepare("SELECT * FROM tool_approvals WHERE status = 'pending' AND expires_at <= ?")
				.all(now) as ApprovalRow[];
			for (const row of expired) this.#settle(approvalOf(row), "expired", now);
			// A crash after dispatch hides the external result. Reusing this approval's ID
			// as the calendar transaction ID allows the connector to retry the same creation.
			const lease = randomUUID();
			const row = this.#db.prepare(`
				UPDATE tool_approvals SET status = 'executing', lease = ?, lease_expires_at = ?
				WHERE id = (
					SELECT id FROM tool_approvals WHERE status = 'approved'
						OR (status = 'executing' AND lease_expires_at <= ?)
					ORDER BY rowid LIMIT 1
				) RETURNING *
			`).get(lease, now + EXECUTION_LEASE_MS, now) as ApprovalRow | undefined;
			return row === undefined ? undefined : { approval: approvalOf(row), lease };
		});
	}

	finish(claim: ActionClaim, status: "completed" | "uncertain" | "revoked", now: number): void {
		this.#transaction(() => {
			const row = this.#db.prepare("SELECT lease FROM tool_approvals WHERE id = ?").get(claim.approval.id);
			if (row?.lease === claim.lease) this.#settle(claim.approval, status, now);
		});
	}

	#settle(approval: Approval, status: TerminalStatus, now: number): void {
		this.#db.prepare("UPDATE tool_approvals SET status = ?, lease = NULL, lease_expires_at = NULL WHERE id = ?")
			.run(status, approval.id);
		const reply = receiptOf(approval.action, status);
		this.#outbox.acknowledge(`approval:${approval.id}`, now);
		this.#outbox.enqueue(`approval-result:${approval.id}`, reply, now);
		if (approval.eventId !== null) {
			this.#db.prepare("UPDATE events SET status = ?, reply = ? WHERE id = ?")
				.run(status === "completed" ? "completed" : "failed", reply, approval.eventId);
		}
	}

	#transaction<T>(operation: () => T): T {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const value = operation();
			this.#db.exec("COMMIT");
			return value;
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}
}

function approvalOf(row: ApprovalRow): Approval {
	return {
		id: row.id,
		sessionId: row.session_id,
		eventId: row.event_id,
		traceId: row.trace_id,
		action: JSON.parse(row.action) as CalendarAction,
		status: row.status,
		expiresAt: row.expires_at,
	};
}

function receiptOf(action: CalendarAction, status: TerminalStatus): string {
	const labels: Record<TerminalStatus, string> = {
		completed: "已创建日程",
		rejected: "已拒绝日程",
		expired: "日程审批已过期",
		uncertain: "日历写入结果待确认，请先查看 Outlook",
		revoked: "日历授权已变化，需重新请求",
	};
	return `${labels[status]}：${calendarSummary(action.draft)}`;
}
