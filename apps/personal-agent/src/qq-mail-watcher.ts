// Waits for QQ INBOX changes through IMAP IDLE and resumes from its saved UID cursor.

import { setTimeout as sleep } from "node:timers/promises";
import { ImapFlow } from "imapflow";
import PostalMime from "postal-mime";
import type { NotificationOutbox } from "./notification-outbox.ts";
import { MailCursorStore } from "./mail-cursor.ts";
import { recruitingSourceId, type RecruitingEmail } from "./recruiting-email.ts";

const MAX_SOURCE_BYTES = 1_000_000;
const RECONNECT_MS = 5_000;
const MAX_IDLE_MS = 24 * 60 * 1_000;

export type QqMailCredentials = { address: string; appPassword: string };
export type MailHandler = (email: RecruitingEmail) => Promise<void>;

export function startQqMailWatcher(
	credentials: QqMailCredentials,
	databasePath: string,
	notifications: NotificationOutbox,
	handleMail: MailHandler,
): { close(): Promise<void>; done: Promise<void> } {
	const cursor = new MailCursorStore(databasePath);
	const stop = new AbortController();
	let activeClient: ImapFlow | undefined;
	const done = reconnectUntilStopped(credentials, cursor, notifications, handleMail, stop.signal, (client) => {
		activeClient = client;
	});
	return {
		done,
		close: async () => {
			stop.abort();
			activeClient?.close();
			try {
				await done;
			} finally {
				cursor.close();
			}
		},
	};
}

async function reconnectUntilStopped(
	credentials: QqMailCredentials,
	cursor: MailCursorStore,
	notifications: NotificationOutbox,
	handleMail: MailHandler,
	signal: AbortSignal,
	setActiveClient: (client: ImapFlow | undefined) => void,
): Promise<void> {
	while (!signal.aborted) {
		try {
			await runConnection(credentials, cursor, notifications, handleMail, signal, setActiveClient);
		} catch {
			if (signal.aborted) return;
			console.warn("QQ 邮箱连接或邮件处理失败，稍后重连");
			try {
				await sleep(RECONNECT_MS, undefined, { signal });
			} catch {
				if (!signal.aborted) throw new Error("mail_reconnect_wait_failed");
			}
		}
	}
}

async function runConnection(
	credentials: QqMailCredentials,
	cursor: MailCursorStore,
	notifications: NotificationOutbox,
	handleMail: MailHandler,
	signal: AbortSignal,
	setActiveClient: (client: ImapFlow | undefined) => void,
): Promise<void> {
	const client = new ImapFlow({
		host: "imap.qq.com",
		port: 993,
		secure: true,
		auth: { user: credentials.address, pass: credentials.appPassword },
		logger: false,
		missingIdleCommand: "STATUS",
		maxIdleTime: MAX_IDLE_MS,
		socketTimeout: MAX_IDLE_MS + 60_000,
	});
	setActiveClient(client);
	let resolveClosed: () => void = () => {};
	const closed = new Promise<void>((resolve) => {
		resolveClosed = resolve;
	});
	client.once("close", resolveClosed);
	client.on("error", () => console.warn("QQ 邮箱 IMAP 连接中断"));
	try {
		await client.connect();
		if (!client.capabilities.has("IDLE")) throw new Error("qq_imap_idle_not_supported");
		const mailbox = await client.mailboxOpen("INBOX", { readOnly: true });
		const uidValidity = mailbox.uidValidity.toString();
		const saved = cursor.get();
		if (saved === undefined) cursor.initialize(uidValidity, mailbox.uidNext - 1);
		else if (saved.uidValidity !== uidValidity) cursor.initialize(uidValidity, mailbox.uidNext - 1);

		let chain = Promise.resolve();
		let failed = false;
		const scheduleNewMail = () => {
			if (failed || signal.aborted) return;
			chain = chain.then(() => processNewMail(client, uidValidity, cursor, notifications, handleMail)).catch(() => {
				failed = true;
				client.close();
			});
		};
		client.on("exists", scheduleNewMail);
		scheduleNewMail();
		await Promise.race([
			closed,
			new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
		]);
		client.close();
		await chain;
		if (failed) throw new Error("mail_processing_failed");
	} finally {
		client.close();
		setActiveClient(undefined);
	}
}

async function processNewMail(
	client: ImapFlow,
	uidValidity: string,
	cursor: MailCursorStore,
	notifications: NotificationOutbox,
	handleMail: MailHandler,
): Promise<void> {
	const mailbox = client.mailbox;
	if (mailbox === false) return;
	const saved = cursor.get();
	if (saved === undefined || saved.uidValidity !== uidValidity) return;
	const status = await client.status("INBOX", { uidNext: true });
	if (status === false || status.uidNext === undefined || saved.lastUid + 1 >= status.uidNext) return;
	const range = `${saved.lastUid + 1}:*`;
	for await (const message of client.fetch(range, { uid: true, source: { maxLength: MAX_SOURCE_BYTES } }, { uid: true })) {
		const sourceId = recruitingSourceId(uidValidity, message.uid);
		try {
			if (message.source === undefined || message.source.length >= MAX_SOURCE_BYTES) {
				notifications.enqueue(sourceId, "收到一封过大的邮件，未能自动分析，请手动检查 QQ 邮箱。", Date.now());
				cursor.advance(uidValidity, message.uid);
				continue;
			}
			const parsed = await PostalMime.parse(message.source);
			await handleMail({
				sourceId,
				from: parsed.headers.find((header) => header.key === "from")?.value ?? "",
				subject: parsed.subject ?? "（无主题）",
				sentAt: parsed.date ?? "",
				text: (parsed.text ?? "").slice(0, 40_000),
			});
		} catch {
			notifications.enqueue(sourceId, "一封新邮件自动分析失败，请手动检查 QQ 邮箱。", Date.now());
		}
		cursor.advance(uidValidity, message.uid);
	}
}
