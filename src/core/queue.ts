import type { Campaign } from "../shared/types";
import { type Ctx, UserError } from "./ctx";

/**
 * Sends line up per service. A campaign starts making mail only when every campaign ahead of it that
 * shares a connection has handed over everything it has due, so lists never compete for the same rate limit.
 * Follow-ups that aren't due yet don't hold the line, and neither does a paused campaign.
 */

interface Entry {
	id: string;
	name: string;
	/** Connections its senders may use. Null means any. */
	lane: Set<string> | null;
}

function lane(ctx: Ctx, senderIds: string[]): Set<string> | null {
	const lists = ctx.db
		.all<{ connection_ids: string }>(
			"SELECT connection_ids FROM senders WHERE id IN (SELECT value FROM json_each(?))",
			JSON.stringify(senderIds),
		)
		.map((row) => JSON.parse(row.connection_ids) as string[]);
	return lists.some((ids) => ids.length === 0) ? null : new Set(lists.flat());
}

const overlap = (a: Entry["lane"], b: Entry["lane"]) =>
	a === null || b === null || [...a].some((id) => b.has(id));

function running(ctx: Ctx): Entry[] {
	return ctx.db
		.all<{ id: string; name: string; sender_ids: string }>(
			"SELECT id, name, sender_ids FROM campaigns WHERE status = 'running' ORDER BY queued_at, rowid",
		)
		.map((row) => ({ id: row.id, name: row.name, lane: lane(ctx, JSON.parse(row.sender_ids)) }));
}

/** People due now plus mail that is written but was never handed to a service. Retries have had their turn. */
const DUE = `SELECT 1 FROM enrollments WHERE campaign_id = ?1 AND status = 'active' AND next_run_at <= ?2
	UNION ALL SELECT 1 FROM messages m WHERE m.campaign_id = ?1 AND m.status = 'queued'
		AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.message_id = m.id)`;

const hasWork = (ctx: Ctx, id: string) => ctx.db.get(`${DUE} LIMIT 1`, id, ctx.now()) !== null;

function remaining(ctx: Ctx, id: string): number {
	return ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM (${DUE})`, id, ctx.now())?.n ?? 0;
}

/** Campaigns that must not send yet. Called on every tick, so it only asks whether work exists. */
export function waitingCampaigns(ctx: Ctx): Set<string> {
	const waiting = new Set<string>();
	const entries = running(ctx);
	if (entries.length < 2) return waiting;
	const ahead: Entry[] = [];
	for (const entry of entries) {
		if (ahead.some((other) => overlap(other.lane, entry.lane))) waiting.add(entry.id);
		if (hasWork(ctx, entry.id)) ahead.push(entry);
	}
	return waiting;
}

export type Ahead = NonNullable<Campaign["waitingFor"]>[number];

/** Who a campaign is waiting for, or would be if it were launched now with these senders. */
export function aheadOf(ctx: Ctx, senderIds: string[], campaignId: string | null): Ahead[] {
	const own = lane(ctx, senderIds);
	const out: Ahead[] = [];
	for (const entry of running(ctx)) {
		if (entry.id === campaignId) break;
		if (!overlap(entry.lane, own)) continue;
		const left = remaining(ctx, entry.id);
		if (left > 0) out.push({ id: entry.id, name: entry.name, remaining: left });
	}
	return out;
}

/** Puts a running campaign at the head of the line. The one it overtakes carries on afterwards. */
export function sendFirst(ctx: Ctx, id: string): void {
	const changed = ctx.db.run(
		`UPDATE campaigns SET queued_at = (SELECT MIN(queued_at) - 1 FROM campaigns WHERE status = 'running')
		 WHERE id = ? AND status = 'running'`,
		id,
	);
	if (!changed) throw new UserError("진행 중인 캠페인이 아닙니다", 409);
	ctx.bus.emit("campaigns");
}
