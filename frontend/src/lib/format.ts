import { localParts, zonedToUtc } from "@shared/time";
import { createMemo, createRoot, createSignal } from "solid-js";

const number = new Intl.NumberFormat("ko-KR");

const build = (timeZone?: string) => ({
	dateTime: new Intl.DateTimeFormat("ko-KR", {
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
		timeZone,
	}),
	full: new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "medium", timeZone }),
});

const [zone, setZone] = createSignal(Intl.DateTimeFormat().resolvedOptions().timeZone);
const formats = createRoot(() => createMemo(() => build(zone())));

/** The workspace's time zone. Sending windows and daily caps run on it, so every time on screen does too. */
export const timezone = zone;
export const setTimezone = setZone;

export const count = (value: number) => number.format(value);

export function percent(part: number, whole: number, digits = 1): string {
	if (!whole) return "–";
	const value = (part / whole) * 100;
	return `${value >= 100 ? 100 : value.toFixed(digits)}%`;
}

/** How the mails of one send leave, in a few words. */
export function spacing(gap: number, jitter: number): string {
	if (!gap) return "간격 없이";
	return `${gap}${jitter ? `~${gap + jitter}` : ""}초 간격`;
}

export const at = (ts: number) => formats().dateTime.format(ts);
export const exactly = (ts: number) => formats().full.format(ts);

export function ago(ts: number, now = Date.now()): string {
	const seconds = Math.round((now - ts) / 1000);
	if (seconds < 0) return until(ts, now);
	if (seconds < 60) return "방금";
	if (seconds < 3600) return `${Math.floor(seconds / 60)}분 전`;
	if (seconds < 86_400) return `${Math.floor(seconds / 3600)}시간 전`;
	if (seconds < 7 * 86_400) return `${Math.floor(seconds / 86_400)}일 전`;
	return at(ts);
}

export function until(ts: number, now = Date.now()): string {
	const seconds = Math.round((ts - now) / 1000);
	if (seconds < 60) return "곧";
	if (seconds < 3600) return `${Math.ceil(seconds / 60)}분 뒤`;
	if (seconds < 86_400) return `${Math.ceil(seconds / 3600)}시간 뒤`;
	return at(ts);
}

export function duration(seconds: number): string {
	if (seconds < 60) return `약 ${Math.max(1, Math.round(seconds))}초`;
	if (seconds < 3600) return `약 ${Math.round(seconds / 60)}분`;
	return `약 ${(seconds / 3600).toFixed(1).replace(/\.0$/, "")}시간`;
}

export function delay(minutes: number): string {
	if (minutes === 0) return "바로";
	if (minutes % 1440 === 0) return `${minutes / 1440}일 뒤`;
	if (minutes % 60 === 0) return `${minutes / 60}시간 뒤`;
	return `${minutes}분 뒤`;
}

/** For `datetime-local` fields, which carry a wall-clock time without a zone. */
export function toField(ts: number): string {
	const p = localParts(ts, zone());
	const two = (value: number) => String(value).padStart(2, "0");
	return `${p.year}-${two(p.month)}-${two(p.day)}T${two(p.hour)}:${two(p.minute)}`;
}

export function fromField(value: string): number | null {
	const [year, month, day, hour, minute] = value.split(/\D/).map(Number);
	return year && month && day ? zonedToUtc(year, month, day, hour * 60 + minute, zone()) : null;
}
