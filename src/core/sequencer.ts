import { newId } from "../lib/ids";
import { MINUTE, SECOND, nextOpen } from "../shared/time";
import type { Pacing, SendWindow, Step, Variant } from "../shared/types";
import { type CampaignRow, campaignRow } from "./campaigns";
import { type ContactRow, contactVariables } from "./contacts";
import type { Ctx } from "./ctx";
import { type MessageRow, enqueue, senderVariables } from "./messages";
import { waitingCampaigns } from "./queue";
import { AD_LABEL, compose } from "./render";
import type { SenderRow } from "./senders";
import { blockedReason } from "./suppressions";
import { nextLocalMidnight, reserve, usedToday } from "./usage";

interface EnrollmentRow {
	id: string;
	campaign_id: string;
	contact_id: string;
	status: string;
	step_index: number;
	next_run_at: number | null;
	sender_id: string | null;
	connection_id: string | null;
	last_message_id: string | null;
	variables: string | null;
}

/** How many mails one campaign may render per tick; keeps the event loop responsive on huge lists. */
const BATCH = 400;
/** Rendered mail waiting to leave. Rendering far ahead would freeze content and ignore later opt-outs. */
const MAX_BACKLOG = 2000;

/** Turns due enrollments into queued messages. Runs on a timer; safe to call as often as you like. */
export function runSequencer(ctx: Ctx): number {
	const now = ctx.now();
	ctx.db.run(
		"UPDATE campaigns SET status = 'running' WHERE status = 'scheduled' AND start_at <= ?",
		now,
	);
	let produced = 0;
	const waiting = waitingCampaigns(ctx);
	for (const campaign of ctx.db.all<CampaignRow>(
		"SELECT * FROM campaigns WHERE status = 'running' ORDER BY queued_at, rowid",
	)) {
		if (waiting.has(campaign.id)) continue;
		produced += advance(ctx, campaign);
		finishIfDone(ctx, campaign.id);
	}
	if (produced > 0) ctx.bus.emit("campaigns");
	return produced;
}

function advance(ctx: Ctx, campaign: CampaignRow): number {
	const now = ctx.now();
	const window = JSON.parse(campaign.send_window) as SendWindow;
	if (nextOpen(now, window) > now || campaign.next_slot_at > now) return 0;
	const pacing = JSON.parse(campaign.pacing) as Pacing;
	const steps = JSON.parse(campaign.steps) as Step[];
	// Mail waiting out a retry of its own doesn't hold up the rest.
	const backlog =
		ctx.db.get<{ n: number }>(
			`SELECT COUNT(*) AS n FROM messages m WHERE m.campaign_id = ? AND m.status = 'queued'
			 AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.message_id = m.id)`,
			campaign.id,
		)?.n ?? 0;
	const paced = pacing.gapSeconds > 0 || pacing.jitterSeconds > 0;
	// With a gap the next mail is made only once the last one has left. Otherwise a blocked service would
	// pile them up and release them all at once.
	const room = paced ? 1 - backlog : Math.min(BATCH, MAX_BACKLOG - backlog);
	if (room <= 0) return 0;

	// Follow-ups go first: a promised second touch matters more than starting someone new.
	const due = ctx.db.all<EnrollmentRow>(
		`SELECT * FROM enrollments WHERE campaign_id = ? AND status = 'active' AND next_run_at <= ?
		 ORDER BY step_index DESC, next_run_at, rowid LIMIT ?`,
		campaign.id,
		now,
		paced ? 20 : room,
	);
	const scope = `campaign:${campaign.id}`;
	let produced = 0;
	for (const enrollment of due) {
		if (produced >= room) break;
		if (pacing.dailyLimit !== null && usedToday(ctx, scope, window.timezone) >= pacing.dailyLimit) {
			ctx.db.run(
				"UPDATE campaigns SET next_slot_at = ? WHERE id = ?",
				nextLocalMidnight(ctx, window.timezone),
				campaign.id,
			);
			break;
		}
		const outcome = ctx.db.tx(() => {
			const result = materialize(ctx, campaign, steps, enrollment);
			if (result === "queued") reserve(ctx, scope, null, window.timezone);
			return result;
		});
		if (outcome === "no_sender") {
			ctx.db.run(
				"UPDATE campaigns SET next_slot_at = ? WHERE id = ?",
				nextLocalMidnight(ctx),
				campaign.id,
			);
			break;
		}
		if (outcome === "queued") produced++;
	}
	if (produced > 0 && paced) {
		const gap = pacing.gapSeconds * SECOND + Math.random() * pacing.jitterSeconds * SECOND;
		ctx.db.run("UPDATE campaigns SET next_slot_at = ? WHERE id = ?", now + gap, campaign.id);
	}
	return produced;
}

type Outcome = "queued" | "skipped" | "no_sender";

function settle(
	ctx: Ctx,
	enrollment: EnrollmentRow,
	status: string,
	note: string | null = null,
): Outcome {
	ctx.db.run(
		"UPDATE enrollments SET status = ?, note = ?, next_run_at = NULL, updated_at = ? WHERE id = ?",
		status,
		note,
		ctx.now(),
		enrollment.id,
	);
	return "skipped";
}

function materialize(
	ctx: Ctx,
	campaign: CampaignRow,
	steps: Step[],
	enrollment: EnrollmentRow,
): Outcome {
	const contact = ctx.db.get<ContactRow>(
		"SELECT * FROM contacts WHERE id = ?",
		enrollment.contact_id,
	);
	if (!contact) return settle(ctx, enrollment, "stopped", "연락처가 삭제되었습니다");
	const blocked = blockedReason(ctx, contact.email, campaign.stream);
	if (blocked) return settle(ctx, enrollment, "suppressed", blocked);

	const previous = enrollment.last_message_id
		? ctx.db.get<MessageRow>("SELECT * FROM messages WHERE id = ?", enrollment.last_message_id)
		: null;
	let index = enrollment.step_index;
	while (steps[index] && previous && unmet(steps[index], previous)) index++;
	const step = steps[index];
	if (!step) return settle(ctx, enrollment, "completed");

	const sender = pickSender(ctx, campaign, enrollment);
	if (!sender) return "no_sender";

	const variant = pickVariant(step, enrollment.id);
	const id = newId("msg", ctx.now());
	const threaded = step.sameThread && previous !== null;
	const adLabel = Boolean(campaign.ad_label);
	const composed = compose(ctx, {
		messageId: id,
		stream: campaign.stream,
		subject: variant.subject,
		body: variant.body,
		format: variant.format,
		variables: {
			...contactVariables(contact),
			...(enrollment.variables ? JSON.parse(enrollment.variables) : {}),
			...senderVariables(sender),
		},
		adLabel,
		tracking: JSON.parse(campaign.tracking),
	});
	if (composed.missing.length > 0) {
		return settle(ctx, enrollment, "skipped", `값이 없는 변수: ${composed.missing.join(", ")}`);
	}
	let subject = composed.subject;
	const headers = { ...composed.headers };
	if (threaded && previous) {
		// The label has to stay in front, so labelled threads repeat the first subject instead of adding "Re:".
		subject =
			previous.subject.startsWith(AD_LABEL) || /^re:/i.test(previous.subject)
				? previous.subject
				: `Re: ${previous.subject}`;
		if (previous.rfc_message_id) {
			const chain = (JSON.parse(previous.headers) as Record<string, string>).References;
			headers["In-Reply-To"] = `<${previous.rfc_message_id}>`;
			headers.References = [chain, `<${previous.rfc_message_id}>`]
				.filter(Boolean)
				.join(" ")
				.slice(-900);
		}
	}
	enqueue(ctx, {
		id,
		idempotencyKey: `${enrollment.id}:${step.id}`,
		stream: campaign.stream,
		to: { email: contact.email, name: contactVariables(contact).name || undefined },
		sender,
		subject,
		html: composed.html,
		text: composed.text,
		headers,
		campaignId: campaign.id,
		enrollmentId: enrollment.id,
		stepId: step.id,
		variantId: variant.id,
		contactId: contact.id,
	});
	ctx.db.run(
		`UPDATE enrollments SET status = 'waiting', step_index = ?, next_run_at = NULL, sender_id = ?, last_message_id = ?, updated_at = ?
		 WHERE id = ?`,
		index,
		sender.id,
		id,
		ctx.now(),
		enrollment.id,
	);
	return "queued";
}

function unmet(step: Step, previous: MessageRow): boolean {
	if (step.condition === "not_opened") return previous.opened_at !== null;
	if (step.condition === "not_clicked") return previous.clicked_at !== null;
	return false;
}

/** The same person always hears from the same sender; new people go to whoever has the most room today. */
function pickSender(ctx: Ctx, campaign: CampaignRow, enrollment: EnrollmentRow): SenderRow | null {
	const load = (id: string) => ctx.db.get<SenderRow>("SELECT * FROM senders WHERE id = ?", id);
	const waiting = (id: string) =>
		ctx.db.get<{ n: number }>(
			"SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND status IN ('queued', 'sending')",
			id,
		)?.n ?? 0;
	const room = (sender: SenderRow) =>
		sender.daily_limit === null
			? Number.POSITIVE_INFINITY
			: sender.daily_limit - usedToday(ctx, `sender:${sender.id}`) - waiting(sender.id);
	if (enrollment.sender_id) {
		const sticky = load(enrollment.sender_id);
		if (sticky) return room(sticky) > 0 ? sticky : null;
	}
	const pool = (JSON.parse(campaign.sender_ids) as string[])
		.map(load)
		.filter((sender): sender is SenderRow => sender !== null && room(sender) > 0)
		.map((sender) => ({
			sender,
			room: room(sender),
			load: usedToday(ctx, `sender:${sender.id}`) + waiting(sender.id),
		}));
	pool.sort((a, b) => (a.room === b.room ? a.load - b.load : b.room - a.room));
	return pool[0]?.sender ?? null;
}

/** Stable split: a person keeps their variant even if the step is rendered again. */
function pickVariant(step: Step, seed: string): Variant {
	const total = step.variants.reduce((sum, variant) => sum + Math.max(0, variant.weight), 0);
	if (total <= 0) return step.variants[0];
	const hash = Number(BigInt.asUintN(32, BigInt(Bun.hash(`${seed}:${step.id}`)))) / 2 ** 32;
	let cursor = hash * total;
	for (const variant of step.variants) {
		cursor -= Math.max(0, variant.weight);
		if (cursor < 0) return variant;
	}
	return step.variants[step.variants.length - 1];
}

/** Called when a provider accepts a sequence mail: schedules the next touch or closes the enrollment. */
export function onSequenceSent(
	ctx: Ctx,
	message: Pick<MessageRow, "enrollment_id" | "campaign_id" | "connection_id">,
	sentAt: number,
): void {
	if (!message.enrollment_id || !message.campaign_id) return;
	const enrollment = ctx.db.get<EnrollmentRow>(
		"SELECT * FROM enrollments WHERE id = ?",
		message.enrollment_id,
	);
	if (enrollment?.status !== "waiting") return;
	const campaign = campaignRow(ctx, message.campaign_id);
	const steps = JSON.parse(campaign.steps) as Step[];
	const next = steps[enrollment.step_index + 1];
	ctx.db.run(
		"UPDATE enrollments SET status = ?, step_index = ?, next_run_at = ?, connection_id = ?, updated_at = ? WHERE id = ?",
		next ? "active" : "completed",
		next ? enrollment.step_index + 1 : enrollment.step_index,
		next ? nextOpen(sentAt + next.delayMinutes * MINUTE, JSON.parse(campaign.send_window)) : null,
		message.connection_id,
		ctx.now(),
		enrollment.id,
	);
	ctx.db.run(
		"UPDATE contacts SET last_contacted_at = ? WHERE id = ?",
		sentAt,
		enrollment.contact_id,
	);
}

function finishIfDone(ctx: Ctx, campaignId: string): void {
	const open = ctx.db.get(
		`SELECT 1 FROM enrollments WHERE campaign_id = ?1 AND status IN ('active', 'waiting')
		 UNION ALL SELECT 1 FROM messages WHERE campaign_id = ?1 AND status IN ('queued', 'sending') LIMIT 1`,
		campaignId,
	);
	if (open) return;
	ctx.db.run(
		"UPDATE campaigns SET status = 'completed', completed_at = ? WHERE id = ? AND status = 'running'",
		ctx.now(),
		campaignId,
	);
	ctx.bus.emit("campaigns");
}
