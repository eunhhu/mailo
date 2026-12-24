import { newId } from "../lib/ids";
import type { ProviderEvent } from "../providers/types";
import type { Guard, MessageStatus } from "../shared/types";
import { type CampaignRow, campaignRow, pauseCampaign } from "./campaigns";
import type { Ctx } from "./ctx";
import type { MessageRow } from "./messages";
import { suppress } from "./suppressions";

/** Vendors deliver events out of order. A later stage is never overwritten by an earlier one. */
const RANK: Record<MessageStatus, number> = {
	queued: 0,
	sending: 1,
	cancelled: 1,
	suppressed: 1,
	uncertain: 2,
	failed: 2,
	sent: 3,
	delivered: 4,
	bounced: 5,
	complained: 6,
};

export function advanceStatus(ctx: Ctx, id: string, next: MessageStatus): void {
	const row = ctx.db.get<{ status: MessageStatus }>("SELECT status FROM messages WHERE id = ?", id);
	if (row && RANK[next] > RANK[row.status])
		ctx.db.run("UPDATE messages SET status = ? WHERE id = ?", next, id);
}

function findMessage(
	ctx: Ctx,
	connectionId: string | null,
	event: ProviderEvent,
): MessageRow | null {
	if (event.mailoId) {
		const row = ctx.db.get<MessageRow>("SELECT * FROM messages WHERE id = ?", event.mailoId);
		if (row) return row;
	}
	if (event.providerMessageId && connectionId) {
		const row = ctx.db.get<MessageRow>(
			"SELECT * FROM messages WHERE connection_id = ? AND provider_message_id = ?",
			connectionId,
			event.providerMessageId,
		);
		if (row) return row;
	}
	return event.rfcMessageId
		? ctx.db.get<MessageRow>("SELECT * FROM messages WHERE rfc_message_id = ?", event.rfcMessageId)
		: null;
}

/** Applies one normalized event. Returns false for repeats and for mail Mailo did not send. */
export function applyEvent(ctx: Ctx, connectionId: string | null, event: ProviderEvent): boolean {
	const message = findMessage(ctx, connectionId, event);
	if (!message) return false;
	const applied = ctx.db.tx(() => {
		const fresh = ctx.db.run(
			"INSERT OR IGNORE INTO events (id, dedupe_key, message_id, type, at, detail, bot) VALUES (?, ?, ?, ?, ?, ?, ?)",
			newId("evt", ctx.now()),
			`${connectionId ?? "mailo"}:${event.dedupeId}`,
			message.id,
			event.type,
			event.at,
			event.detail?.slice(0, 1000),
			event.bot ?? false,
		);
		if (!fresh) return false;

		// Hearing about a message proves it was accepted, which settles an uncertain send.
		if (event.type !== "failed") {
			ctx.db.run(
				`UPDATE messages SET sent_at = COALESCE(sent_at, ?), rfc_message_id = COALESCE(rfc_message_id, ?),
					provider_message_id = COALESCE(provider_message_id, ?) WHERE id = ?`,
				event.at,
				event.rfcMessageId,
				event.providerMessageId,
				message.id,
			);
		}
		switch (event.type) {
			case "accepted":
				if (message.status === "uncertain") advanceStatus(ctx, message.id, "sent");
				break;
			case "delivered":
				ctx.db.run(
					"UPDATE messages SET delivered_at = COALESCE(delivered_at, ?) WHERE id = ?",
					event.at,
					message.id,
				);
				advanceStatus(ctx, message.id, "delivered");
				break;
			case "bounced":
			case "soft_bounced":
				advanceStatus(ctx, message.id, "bounced");
				ctx.db.run(
					"UPDATE messages SET error = ?, closed_at = ? WHERE id = ?",
					event.detail ?? "반송되었습니다",
					event.at,
					message.id,
				);
				if (event.type === "bounced") suppress(ctx, message.to_email, "hard_bounce", message.id);
				endEnrollment(ctx, message, "bounced", event.detail);
				break;
			case "complained":
				advanceStatus(ctx, message.id, "complained");
				ctx.db.run("UPDATE messages SET closed_at = ? WHERE id = ?", event.at, message.id);
				suppress(ctx, message.to_email, "complaint", message.id);
				break;
			case "unsubscribed":
				suppress(ctx, message.to_email, "unsubscribe", message.id);
				break;
			case "failed":
				ctx.db.run(
					"UPDATE messages SET status = 'failed', error = ?, closed_at = ? WHERE id = ? AND status IN ('sending', 'sent', 'uncertain')",
					event.detail ?? "발송 서비스가 처리하지 못했습니다",
					event.at,
					message.id,
				);
				endEnrollment(ctx, message, "failed", event.detail);
				break;
			case "opened":
				if (!event.bot)
					ctx.db.run(
						"UPDATE messages SET opened_at = COALESCE(opened_at, ?) WHERE id = ?",
						event.at,
						message.id,
					);
				break;
			case "clicked":
				// A click implies an open even when images were blocked.
				if (!event.bot) {
					ctx.db.run(
						"UPDATE messages SET clicked_at = COALESCE(clicked_at, ?), opened_at = COALESCE(opened_at, ?) WHERE id = ?",
						event.at,
						event.at,
						message.id,
					);
				}
				break;
			case "deferred":
				break;
		}
		return true;
	});
	if (applied) {
		if (connectionId)
			ctx.db.run("UPDATE connections SET last_event_at = ? WHERE id = ?", ctx.now(), connectionId);
		if (message.campaign_id && ["bounced", "soft_bounced", "complained"].includes(event.type))
			guardCampaign(ctx, message.campaign_id);
		ctx.bus.emit("messages");
		if (message.campaign_id) ctx.bus.emit("campaigns");
	}
	return applied;
}

export function endEnrollment(
	ctx: Ctx,
	message: Pick<MessageRow, "enrollment_id">,
	status: string,
	note?: string | null,
): void {
	if (!message.enrollment_id) return;
	ctx.db.run(
		"UPDATE enrollments SET status = ?, note = ?, next_run_at = NULL, updated_at = ? WHERE id = ? AND status IN ('active', 'waiting', 'completed')",
		status,
		note?.slice(0, 500),
		ctx.now(),
		message.enrollment_id,
	);
}

/** Stops a campaign that is hurting the sending domain before the vendor does. */
export function guardCampaign(ctx: Ctx, campaignId: string): void {
	const row: CampaignRow = campaignRow(ctx, campaignId);
	const guard = JSON.parse(row.guard) as Guard;
	if (!guard.enabled || row.status !== "running") return;
	const stats = ctx.db.get<{ sent: number; bounced: number; complained: number }>(
		`SELECT SUM(sent_at IS NOT NULL) AS sent, SUM(status = 'bounced') AS bounced, SUM(status = 'complained') AS complained
		 FROM messages WHERE campaign_id = ?`,
		campaignId,
	);
	if (!stats || stats.sent < guard.minSample) return;
	const bounceRate = (stats.bounced / stats.sent) * 100;
	const complaintRate = (stats.complained / stats.sent) * 100;
	if (bounceRate > guard.maxBounceRate) {
		pauseCampaign(
			ctx,
			campaignId,
			`반송률이 ${bounceRate.toFixed(1)}%로 기준 ${guard.maxBounceRate}%를 넘어 자동으로 멈췄습니다`,
		);
	} else if (complaintRate > guard.maxComplaintRate) {
		pauseCampaign(
			ctx,
			campaignId,
			`스팸 신고율이 ${complaintRate.toFixed(2)}%로 기준 ${guard.maxComplaintRate}%를 넘어 자동으로 멈췄습니다`,
		);
	}
}
