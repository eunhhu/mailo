import type { SendWindow } from "./types";

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
	let found = formatters.get(timezone);
	if (!found) {
		found = new Intl.DateTimeFormat("en-US", {
			timeZone: timezone,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
		formatters.set(timezone, found);
	}
	return found;
}

export function isTimezone(value: string): boolean {
	try {
		formatter(value);
		return true;
	} catch {
		return false;
	}
}

interface LocalParts {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
}

export function localParts(ts: number, timezone: string): LocalParts {
	const out: Record<string, number> = {};
	for (const part of formatter(timezone).formatToParts(ts)) {
		if (part.type !== "literal") out[part.type] = Number(part.value);
	}
	return out as unknown as LocalParts;
}

export function localDay(ts: number, timezone: string): string {
	const p = localParts(ts, timezone);
	return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function offsetAt(ts: number, timezone: string): number {
	const p = localParts(ts, timezone);
	const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
	return asUtc - Math.floor(ts / 1000) * 1000;
}

/** Wall-clock time in a zone to an instant. Resolves twice so DST changes land on the right side. */
export function zonedToUtc(
	year: number,
	month: number,
	day: number,
	minutes: number,
	timezone: string,
): number {
	const wall = Date.UTC(year, month - 1, day, 0, minutes);
	const first = wall - offsetAt(wall, timezone);
	return wall - offsetAt(first, timezone);
}

export function startOfLocalDay(ts: number, timezone: string, addDays = 0): number {
	const p = localParts(ts, timezone);
	return zonedToUtc(p.year, p.month, p.day + addDays, 0, timezone);
}

function toMinutes(clock: string): number {
	const [h, m] = clock.split(":").map(Number);
	return h * 60 + m;
}

/** Returns `ts` when the window is open, otherwise the next instant it opens. */
export function nextOpen(ts: number, window: SendWindow): number {
	if (window.days.length === 0) return ts;
	const start = toMinutes(window.start);
	const end = toMinutes(window.end);
	const p = localParts(ts, window.timezone);
	for (let offset = 0; offset <= 8; offset++) {
		const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day + offset)).getUTCDay();
		if (!window.days.includes(weekday)) continue;
		const open = zonedToUtc(p.year, p.month, p.day + offset, start, window.timezone);
		const close = zonedToUtc(p.year, p.month, p.day + offset, end, window.timezone);
		if (ts < open) return open;
		if (ts < close) return ts;
	}
	return ts;
}
