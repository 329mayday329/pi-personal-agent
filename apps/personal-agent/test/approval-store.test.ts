// Covers approval decisions and ownership of a resumed calendar action.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { CalendarAction } from "../src/calendar-action.ts";
import { EventInbox } from "../src/event-inbox.ts";

const ACTION: CalendarAction = {
	draft: { title: "面试", start: "2027-01-08T15:00", end: "2027-01-08T16:00" },
	target: { id: "calendar-1", label: "测试日历" },
};

test("cannot execute rejected or expired approvals and fences an expired execution lease", () => {
	const inbox = new EventInbox(":memory:");
	try {
		const rejected = inbox.approvals.request("session", "trace-1", ACTION, 0);
		assert.equal(inbox.approvals.decide(rejected.id, "reject", 1)?.status, "rejected");
		assert.equal(inbox.approvals.decide(rejected.id, "approve", 2)?.status, "rejected");
		const expired = inbox.approvals.request("session", "trace-2", ACTION, 0);
		assert.equal(inbox.approvals.decide(expired.id, "approve", expired.expiresAt)?.status, "expired");
		assert.equal(inbox.approvals.claim(expired.expiresAt), undefined);

		const approved = inbox.approvals.request("session", "trace-3", ACTION, 0);
		assert.equal(inbox.approvals.decide(approved.id, "approve", 1)?.status, "approved");
		const stale = inbox.approvals.claim(2);
		assert.ok(stale);
		assert.equal(inbox.approvals.claim(180_001), undefined);
		const resumed = inbox.approvals.claim(180_002);
		assert.ok(resumed);
		assert.equal(resumed.approval.id, approved.id);
		assert.deepEqual(resumed.approval.action, ACTION);
		inbox.approvals.finish(stale, "completed", 180_003);
		assert.equal(inbox.approvals.recent()[0].status, "executing");
		inbox.approvals.finish(resumed, "revoked", 180_004);
		assert.equal(inbox.approvals.recent()[0].status, "revoked");
		assert.equal(inbox.approvals.claim(180_005), undefined);
	} finally {
		inbox.close();
	}
});
