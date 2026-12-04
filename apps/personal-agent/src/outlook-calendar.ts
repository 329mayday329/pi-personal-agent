// Adds confirmed recruiting dates to the signed-in Outlook calendar through Microsoft Graph.

import { DeviceCodeCredential } from "@azure/identity";
import { CALENDAR_TIME_ZONE as TIME_ZONE, type CalendarConnector } from "./calendar-action.ts";
import { calendarTransactionId, type RecruitingEmail, type RecruitingEvent } from "./recruiting-email.ts";

const GRAPH_SCOPE = ["User.Read", "Calendars.ReadWrite"];
const GRAPH_EVENTS_URL = "https://graph.microsoft.com/v1.0/me/calendar/events";
const GRAPH_CALENDAR_URL = "https://graph.microsoft.com/v1.0/me/calendar";

export async function createOutlookCalendarWriter(clientId: string, tenantId: string): Promise<CalendarConnector & {
	addRecruitingEvent(email: RecruitingEmail, event: RecruitingEvent): Promise<void>;
}> {
	const credential = new DeviceCodeCredential({
		clientId,
		tenantId,
		userPromptCallback: ({ message }) => console.log(message),
	});
	const getToken = async () => {
		const accessToken = await credential.getToken(GRAPH_SCOPE);
		if (accessToken === null) throw new Error("outlook_token_unavailable");
		return accessToken.token;
	};
	const initialToken = await getToken();
	const calendar = await fetch(`${GRAPH_CALENDAR_URL}?$select=id,name,owner`, {
		headers: { authorization: `Bearer ${initialToken}` },
		signal: AbortSignal.timeout(20_000),
	});
	if (!calendar.ok) throw new Error("outlook_calendar_unavailable");
	const value: unknown = await calendar.json();
	if (value === null || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" ||
		!("name" in value) || typeof value.name !== "string") throw new Error("invalid_outlook_calendar");
	const target = { id: value.id, label: value.name };
	if ("owner" in value && value.owner !== null && typeof value.owner === "object" &&
		"address" in value.owner && typeof value.owner.address === "string") {
		target.label += `（${value.owner.address}）`;
	}
	const postEvent = async (url: string, event: object) => {
		const response = await fetch(url, {
			method: "POST",
			headers: {
				authorization: `Bearer ${await getToken()}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(event),
			signal: AbortSignal.timeout(20_000),
		});
		if (!response.ok) throw new Error("outlook_event_create_failed");
	};
	return {
		target,
		execute: async ({ draft, target: approved }, transactionId) => {
			await postEvent(`https://graph.microsoft.com/v1.0/me/calendars/${encodeURIComponent(approved.id)}/events`, {
				subject: draft.title,
				start: { dateTime: `${draft.start}:00`, timeZone: TIME_ZONE },
				end: { dateTime: `${draft.end}:00`, timeZone: TIME_ZONE },
				transactionId,
			});
		},
		addRecruitingEvent: async (email, event) => {
			await postEvent(GRAPH_EVENTS_URL, {
				subject: `${eventLabel(event.category)}：${event.title}`,
				body: {
					contentType: "text",
					content: `邮件主题：${email.subject}\n发件人：${email.from}\n邮件证据：${event.evidence}`,
				},
				...calendarTimes(event),
				showAs: event.category === "deadline" ? "free" : "busy",
				transactionId: calendarTransactionId(event),
			});
		},
	};
}

function calendarTimes(event: RecruitingEvent): {
	start: { dateTime: string; timeZone: string };
	end: { dateTime: string; timeZone: string };
	isAllDay: boolean;
} {
	if (event.time === null) {
		return {
			start: { dateTime: `${event.date}T00:00:00`, timeZone: TIME_ZONE },
			end: { dateTime: `${nextDate(event.date)}T00:00:00`, timeZone: TIME_ZONE },
			isAllDay: true,
		};
	}
	const start = `${event.date}T${event.time}:00`;
	const minutes = event.category === "deadline" ? 15 : 60;
	return {
		start: { dateTime: start, timeZone: TIME_ZONE },
		end: { dateTime: addMinutes(start, minutes), timeZone: TIME_ZONE },
		isAllDay: false,
	};
}

function nextDate(value: string): string {
	const date = new Date(`${value}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + 1);
	return date.toISOString().slice(0, 10);
}

function addMinutes(localDateTime: string, minutes: number): string {
	const utc = Date.parse(`${localDateTime}+08:00`) + minutes * 60_000;
	return new Date(utc + 8 * 60 * 60_000).toISOString().slice(0, 19);
}

function eventLabel(category: RecruitingEvent["category"]): string {
	switch (category) {
		case "interview":
			return "面试";
		case "written_test":
			return "笔试";
		case "assessment":
			return "测评";
		case "deadline":
			return "测评截止";
	}
}
