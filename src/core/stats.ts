import { DAY, localDay, startOfLocalDay } from "../shared/time";
import type { Overview } from "../shared/types";
import { listCampaigns } from "./campaigns";
import { listConnections } from "./connections";
import type { Ctx } from "./ctx";
import { getSettings } from "./settings";

function totals(ctx: Ctx, since: number): Overview["today"] {
	return ctx.db.get<Overview["today"]>(
		`SELECT COUNT(*) AS sent, COALESCE(SUM(delivered_at IS NOT NULL), 0) AS delivered, COALESCE(SUM(opened_at IS NOT NULL), 0) AS opened,
			COALESCE(SUM(clicked_at IS NOT NULL), 0) AS clicked, COALESCE(SUM(replied_at IS NOT NULL), 0) AS replied,
			COALESCE(SUM(status = 'bounced'), 0) AS bounced, COALESCE(SUM(status = 'complained'), 0) AS complained
		 FROM messages WHERE sent_at >= ?`,
		since,
	) as Overview["today"];
}

export function overview(ctx: Ctx, days = 14): Overview {
	const settings = getSettings(ctx);
	const { timezone } = settings;
	const today = startOfLocalDay(ctx.now(), timezone);
	const from = startOfLocalDay(ctx.now(), timezone, -(days - 1));
	const series = new Map<string, Overview["series"][number]>();
	for (let i = 0; i < days; i++) {
		const day = localDay(startOfLocalDay(ctx.now(), timezone, i - days + 1) + DAY / 2, timezone);
		series.set(day, { day, transactional: 0, marketing: 0, cold: 0 });
	}
	// Hour buckets keep the scan small and still land on the right local day.
	for (const row of ctx.db.all<{
		hour: number;
		stream: "transactional" | "marketing" | "cold";
		n: number;
	}>(
		"SELECT sent_at / 900000 AS hour, stream, COUNT(*) AS n FROM messages WHERE sent_at >= ? GROUP BY 1, 2",
		from,
	)) {
		const point = series.get(localDay(row.hour * 900_000, timezone));
		if (point) point[row.stream] += row.n;
	}
	const queue = ctx.db.get<Overview["queue"]>(
		`SELECT COALESCE(SUM(status = 'queued'), 0) AS queued, COALESCE(SUM(status = 'sending'), 0) AS sending,
			COALESCE(SUM(status = 'queued' AND hold_reason IS NOT NULL), 0) AS held, COALESCE(SUM(status = 'uncertain'), 0) AS uncertain,
			MIN(CASE WHEN status = 'queued' THEN send_at END) AS nextAt
		 FROM messages WHERE status IN ('queued', 'sending', 'uncertain')`,
	) as Overview["queue"];
	const exists = (sql: string) => ctx.db.get(sql) !== null;
	return {
		today: totals(ctx, today),
		last30: totals(ctx, today - 29 * DAY),
		series: [...series.values()],
		queue,
		connections: listConnections(ctx),
		campaigns: listCampaigns(ctx, ["running", "scheduled", "paused"]),
		unreadReplies:
			ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM replies WHERE read = 0 AND auto = 0")
				?.n ?? 0,
		setup: {
			connection: exists("SELECT 1 FROM connections LIMIT 1"),
			sender: exists("SELECT 1 FROM senders LIMIT 1"),
			contacts: exists("SELECT 1 FROM contacts LIMIT 1"),
			publicUrl: settings.publicUrl.startsWith("https://"),
			campaign: exists("SELECT 1 FROM campaigns WHERE launched_at IS NOT NULL LIMIT 1"),
		},
	};
}
