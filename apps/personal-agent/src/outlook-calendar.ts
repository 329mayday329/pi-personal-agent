// Adds confirmed recruiting dates to the signed-in Outlook calendar through Microsoft Graph.

import { DeviceCodeCredential } from "@azure/identity";
import { calendarTransactionId, type RecruitingEmail, type RecruitingEvent } from "./recruiting-email.ts";

const GRAPH_SCOPE = ["User.Read", "Calendars.ReadWrite"];
const GRAPH_EVENTS_URL = "https://graph.microsoft.com/v1.0/me/calendar/events";
const TIME_ZONE = "China Standard Time";

export async function createOutlookCalendarWriter(clientId: string, tenantId: string): Promise<(email: RecruitingEmail, event: RecruitingEvent) => Promise<void>> {
	const credential = new DeviceCodeCredential({
		clientId,
		tenantId,
		userPromptCallback: ({ message }) => console.log(message),
	});
	const initialToken = await credential.getToken(GRAPH_SCOPE);
	if (initialToken === null) throw new Error("outlook_token_unavailable");
	return async (email, event) => {
		const accessToken = await credential.getToken(GRAPH_SCOPE);
		if (accessToken === null) throw new Error("outlook_token_unavailable");
		const { start, end, isAllDay } = calendarTimes(event);
		const response = await fetch(GRAPH_EVENTS_URL, {
			method: "POST",
			headers: {
				authorization: `Bearer ${accessToken.token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				subject: `${eventLabel(event.category)}：${event.title}`,
				body: {
					contentType: "text",
					content: `邮件主题：${email.subject}\n发件人：${email.from}\n邮件证据：${event.evidence}`,
				},
				start,
				end,
				isAllDay,
				showAs: event.category === "deadline" ? "free" : "busy",
				transactionId: calendarTransactionId(event),
			}),
		});
		if (!response.ok) throw new Error("outlook_event_create_failed");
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
