// Resolves daily intelligence dates and run times in the user's timezone.

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Returns the calendar date for a Unix timestamp in Asia/Shanghai. */
export function shanghaiDate(timestamp: number): string {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: "Asia/Shanghai",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(timestamp);
	const year = parts.find((part) => part.type === "year")!.value;
	const month = parts.find((part) => part.type === "month")!.value;
	const day = parts.find((part) => part.type === "day")!.value;
	return `${year}-${month}-${day}`;
}

/** Returns today's 09:00 run time, including a missed run after startup. */
export function todayNineInShanghai(timestamp: number): number {
	const local = new Date(timestamp + SHANGHAI_OFFSET_MS);
	return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 1);
}

/** Returns the next 09:00 run time after the supplied timestamp. */
export function nextNineInShanghai(timestamp: number): number {
	return todayNineInShanghai(timestamp) + DAY_MS;
}
