import { DAY, localDay, startOfLocalDay } from "../shared/time";
import type { Warmup } from "../shared/types";
import type { Ctx } from "./ctx";
import { getSettings } from "./settings";

/** Counters are reserved before a send and released on refusal, so a burst can't overshoot a daily cap. */
export function reserve(ctx: Ctx, scope: string, limit: number | null, timezone?: string): boolean {
	const day = localDay(ctx.now(), timezone ?? getSettings(ctx).timezone);
	return ctx.db.tx(() => {
		if (limit !== null && usedOn(ctx, scope, day) >= limit) return false;
		ctx.db.run(
			"INSERT INTO usage (scope, day, sent) VALUES (?, ?, 1) ON CONFLICT (scope, day) DO UPDATE SET sent = sent + 1",
			scope,
			day,
		);
		return true;
	});
}

/** Takes as many slots as the cap still allows, up to `count`. */
export function reserveMany(ctx: Ctx, scope: string, count: number, limit: number | null): number {
	const day = localDay(ctx.now(), getSettings(ctx).timezone);
	return ctx.db.tx(() => {
		const granted =
			limit === null ? count : Math.max(0, Math.min(count, limit - usedOn(ctx, scope, day)));
		if (granted > 0) {
			ctx.db.run(
				"INSERT INTO usage (scope, day, sent) VALUES (?1, ?2, ?3) ON CONFLICT (scope, day) DO UPDATE SET sent = sent + ?3",
				scope,
				day,
				granted,
			);
		}
		return granted;
	});
}

export function release(ctx: Ctx, scope: string, count = 1, timezone?: string): void {
	const day = localDay(ctx.now(), timezone ?? getSettings(ctx).timezone);
	ctx.db.run(
		"UPDATE usage SET sent = MAX(0, sent - ?) WHERE scope = ? AND day = ?",
		count,
		scope,
		day,
	);
}

export function usedToday(ctx: Ctx, scope: string, timezone?: string): number {
	return usedOn(ctx, scope, localDay(ctx.now(), timezone ?? getSettings(ctx).timezone));
}

function usedOn(ctx: Ctx, scope: string, day: string): number {
	return (
		ctx.db.get<{ sent: number }>("SELECT sent FROM usage WHERE scope = ? AND day = ?", scope, day)
			?.sent ?? 0
	);
}

export function nextLocalMidnight(ctx: Ctx, timezone?: string): number {
	return startOfLocalDay(ctx.now(), timezone ?? getSettings(ctx).timezone, 1);
}

/** Today's cap: the configured limit, or the warm-up curve while it is still below that limit. */
export function effectiveLimit(
	ctx: Ctx,
	dailyLimit: number | null,
	warmup: Warmup | null,
): number | null {
	if (!warmup?.enabled) return dailyLimit;
	const { timezone } = getSettings(ctx);
	const days = Math.max(
		0,
		Math.round(
			(startOfLocalDay(ctx.now(), timezone) - startOfLocalDay(warmup.startedAt, timezone)) / DAY,
		),
	);
	const allowed = Math.floor(warmup.startPerDay * (1 + warmup.growth / 100) ** days);
	if (dailyLimit === null) return allowed > 100_000 ? null : allowed;
	return Math.min(allowed, dailyLimit);
}
