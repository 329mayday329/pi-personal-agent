// Validates calendar tool arguments before creating a reviewable action.

export const CALENDAR_REQUEST = "personal_calendar_request";
export const CALENDAR_TIME_ZONE = "China Standard Time";

export type CalendarDraft = { title: string; start: string; end: string };
export type CalendarTarget = { id: string; label: string };
export type CalendarAction = { draft: CalendarDraft; target: CalendarTarget };
export type CalendarConnector = {
	target: CalendarTarget;
	execute(action: CalendarAction, transactionId: string): Promise<void>;
};

export function calendarDraftOf(value: unknown): CalendarDraft | undefined {
	if (
		value === null || typeof value !== "object" ||
		!("title" in value) || typeof value.title !== "string" ||
		value.title.trim() === "" || value.title.length > 120 || /[\r\n]/.test(value.title) ||
		!("start" in value) || !isLocalMinute(value.start) ||
		!("end" in value) || !isLocalMinute(value.end) || value.end <= value.start
	) return undefined;
	return { title: value.title.trim(), start: value.start, end: value.end };
}

export function calendarPreview(action: CalendarAction): string {
	return `${calendarSummary(action.draft)} · ${action.target.label}`;
}

export function calendarSummary(draft: CalendarDraft): string {
	const { title, start, end } = draft;
	return `「${title}」 · ${start.replace("T", " ")} 至 ${end.replace("T", " ")}（北京时间）`;
}

function isLocalMinute(value: unknown): value is string {
	if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) || value.startsWith("0000")) return false;
	const time = Date.parse(`${value}Z`);
	return Number.isFinite(time) && new Date(time).toISOString().slice(0, 16) === value;
}
