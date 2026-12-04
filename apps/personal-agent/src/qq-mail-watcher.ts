// Waits for QQ INBOX changes through IMAP IDLE and resumes from its saved UID cursor.

import { setTimeout as sleep } from "node:timers/promises";
import { ImapFlow, ImapFlowErrorCode, type ImapFlowError } from "imapflow";
import PostalMime from "postal-mime";
import type { NotificationOutbox } from "./notification-outbox.ts";
import { MailCursorStore } from "./mail-cursor.ts";
import { recruitingSourceId, type RecruitingEmail } from "./recruiting-email.ts";

const MAX_SOURCE_BYTES = 1_000_000;
const RECONNECT_MS = 5_000;
const MAX_IDLE_MS = 24 * 60 * 1_000;

export type QqMailCredentials = { address: string; appPassword: string };
export type MailHandler = (email: RecruitingEmail) => Promise<void>;
type ConnectionOutcome = { kind: "reconnect" } | { kind: "stopped" } | { kind: "idle_unsupported" };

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
			const outcome = await runConnection(credentials, cursor, notifications, handleMail, signal, setActiveClient);
			if (outcome.kind !== "reconnect") return;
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
): Promise<ConnectionOutcome> {
	const client = new ImapFlow({
		host: "imap.qq.com",
		port: 993,
		secure: true,
		auth: { user: credentials.address, pass: credentials.appPassword },
		logger: false,
		emitLogs: true,
		maxIdleTime: MAX_IDLE_MS,
		socketTimeout: MAX_IDLE_MS + 60_000,
	});
	setActiveClient(client);
	let idleRejected = false;
	let idleUnsupported = false;
	let resolveClosed: () => void = () => {};
	const closed = new Promise<void>((resolve) => {
		resolveClosed = resolve;
	});
	client.once("close", resolveClosed);
	client.on("error", () => console.warn("QQ 邮箱 IMAP 连接中断"));
	client.on("log", (entry) => {
		if (entry.msg !== "IDLE session failed") return;
		idleRejected = true;
		const error = entry.err as Pick<ImapFlowError, "code" | "responseStatus"> | undefined;
		idleUnsupported =
			(error?.responseStatus === "NO" || error?.responseStatus === "BAD") && error.code !== ImapFlowErrorCode.ETHROTTLE;
		client.close();
	});
	try {
		await client.connect();
		if (!client.capabilities.has("IDLE")) {
			notifyIdleUnsupported(notifications);
			return { kind: "idle_unsupported" };
		}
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
		let resolveAborted: () => void = () => {};
		const aborted = new Promise<void>((resolve) => {
			resolveAborted = resolve;
			if (signal.aborted) resolve();
			else signal.addEventListener("abort", resolveAborted, { once: true });
		});
		try {
			await Promise.race([closed, aborted]);
		} finally {
			signal.removeEventListener("abort", resolveAborted);
		}
		client.close();
		await chain;
		if (failed) throw new Error("mail_processing_failed");
		if (idleUnsupported) {
			notifyIdleUnsupported(notifications);
			return { kind: "idle_unsupported" };
		}
		if (idleRejected && !signal.aborted) throw new Error("qq_imap_idle_failed");
		return signal.aborted ? { kind: "stopped" } : { kind: "reconnect" };
	} finally {
		client.close();
		setActiveClient(undefined);
	}
}

function notifyIdleUnsupported(notifications: NotificationOutbox): void {
	const message = "QQ 邮箱服务器未提供可用的 IMAP IDLE；邮件监听已停止，未启用轮询。";
	const now = Date.now();
	notifications.enqueue(`qq-mail-idle-unavailable:${now}`, message, now);
	console.error(message);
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
			notifications.enqueue(sourceId, "一封新邮件自动处理失败，请手动检查 QQ 邮箱和 Outlook 日历。", Date.now());
		}
		cursor.advance(uidValidity, message.uid);
	}
}
