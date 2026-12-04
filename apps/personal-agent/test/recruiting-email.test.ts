// Checks mail evidence grounding and calendar idempotency per source email.

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { calendarTransactionId, createRecruitingEmailClassifier, type RecruitingEmail, type RecruitingEvent } from "../src/recruiting-email.ts";

test("accepts explicit schedule evidence and rejects invented evidence", async (context) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-classifier-"));
	context.after(() => rm(directory, { recursive: true, force: true }));
	const email: RecruitingEmail = {
		sourceId: "qq-mail:42:8",
		from: "招聘@example.com",
		subject: "面试安排",
		sentAt: "2026-12-04T10:00:00+08:00",
		text: "面试安排：2027年1月5日上午10点。",
	};
	const entry = join(directory, "fake-pi.mjs");
	const run = async (evidence: string) => {
		await writeFile(
			entry,
			`for await (const chunk of process.stdin) { void chunk; }\nprocess.stdout.write(JSON.stringify(${JSON.stringify({
				kind: "event",
				category: "interview",
				title: "华为面试",
				date: "2027-01-05",
				time: "10:00",
				confidence: 0.96,
				evidence,
			})}));\n`,
		);
		return createRecruitingEmailClassifier(entry, directory)(email);
	};

	assert.deepEqual(await run("2027年1月5日上午10点"), {
		kind: "event",
		event: {
			sourceId: email.sourceId,
			category: "interview",
			title: "华为面试",
			date: "2027-01-05",
			time: "10:00",
			evidence: "2027年1月5日上午10点",
		},
	});
	await assert.rejects(run("2027年1月6日上午10点"), /invalid_mail_classification/);
});

test("keeps a stable calendar transaction ID for retries of one source email", () => {
	const event: RecruitingEvent = {
		sourceId: "qq-mail:42:8",
		category: "interview",
		title: "华为面试",
		date: "2027-01-05",
		time: "10:00",
		evidence: "2027年1月5日上午10点",
	};
	assert.equal(calendarTransactionId(event), calendarTransactionId({ ...event, title: "华为软件岗面试" }));
	assert.notEqual(calendarTransactionId(event), calendarTransactionId({ ...event, sourceId: "qq-mail:42:9" }));
});
