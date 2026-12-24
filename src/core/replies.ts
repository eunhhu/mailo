import PostalMime from "postal-mime";
import { isEmail, normalizeEmail, stripAngles } from "../lib/email";
import { newId } from "../lib/ids";
import { DAY, MINUTE } from "../shared/time";
import type { Reply } from "../shared/types";
import { type Ctx, notFound } from "./ctx";
import type { MessageRow } from "./messages";
import { type MailboxConfig, type SenderRow, imapClient } from "./senders";
import { suppress } from "./suppressions";

export interface InboundMail {
	/** Message-ID, or anything stable, so polling the same mail twice records it once. */
	id: string;
	from: string;
	fromName?: string;
	subject: string;
	text: string;
	references: string[];
	/** Auto-Submitted, vacation notices and the like. */
	auto: boolean;
	at: number;
}

const REPLY_WINDOW = 90 * DAY;

/** Only an unmistakable request counts: the whole subject or the whole first line, never a word inside a sentence. */
const OPT_OUT = /^\s*(수신\s*거부|구독\s*취소|unsubscribe|opt[- ]?out|stop)\s*[.!]?\s*$/i;

function asksToStop(mail: InboundMail): boolean {
	if (mail.auto) return false;
	const firstLine = stripQuoted(mail.text).split("\n", 1)[0] ?? "";
	return OPT_OUT.test(mail.subject) || OPT_OUT.test(firstLine);
}

/** Ties an incoming mail to what it answers. Returns false when it has nothing to do with mail we sent. */
export function recordInbound(ctx: Ctx, mail: InboundMail): boolean {
	const from = normalizeEmail(mail.from);
	if (!isEmail(from)) return false;
	const references = mail.references.map(stripAngles).filter(Boolean);
	const message =
		(references.length
			? ctx.db.get<MessageRow>(
					"SELECT * FROM messages WHERE rfc_message_id IN (SELECT value FROM json_each(?)) ORDER BY sent_at DESC LIMIT 1",
					JSON.stringify(references),
				)
			: null) ??
		// Some vendors never reveal the Message-ID they used; the address is the next best link.
		ctx.db.get<MessageRow>(
			"SELECT * FROM messages WHERE to_email = ? AND campaign_id IS NOT NULL AND sent_at BETWEEN ? AND ? ORDER BY sent_at DESC LIMIT 1",
			from,
			mail.at - REPLY_WINDOW,
			mail.at,
		);
	if (!message) return false;

	return ctx.db.tx(() => {
		const fresh = ctx.db.run(
			`INSERT OR IGNORE INTO replies (id, dedupe_key, message_id, campaign_id, contact_id, from_email, from_name, subject, text, auto, received_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			newId("rep", ctx.now()),
			mail.id,
			message.id,
			message.campaign_id,
			message.contact_id,
			from,
			mail.fromName ?? "",
			mail.subject.slice(0, 500),
			mail.text.slice(0, 20_000),
			mail.auto,
			mail.at,
		);
		if (!fresh) return false;
		// An out-of-office notice is not an answer; the sequence goes on.
		if (!mail.auto) {
			ctx.db.run(
				"UPDATE messages SET replied_at = COALESCE(replied_at, ?) WHERE id = ?",
				mail.at,
				message.id,
			);
			const campaign = message.campaign_id
				? ctx.db.get<{ stop_on_reply: number }>(
						"SELECT stop_on_reply FROM campaigns WHERE id = ?",
						message.campaign_id,
					)
				: null;
			if (campaign?.stop_on_reply && message.enrollment_id) {
				ctx.db.run(
					"UPDATE enrollments SET status = 'replied', next_run_at = NULL, updated_at = ? WHERE id = ? AND status IN ('active', 'waiting', 'completed')",
					ctx.now(),
					message.enrollment_id,
				);
				ctx.db.run(
					"UPDATE messages SET status = 'cancelled', closed_at = ? WHERE enrollment_id = ? AND status = 'queued'",
					ctx.now(),
					message.enrollment_id,
				);
			}
		}
		if (asksToStop(mail)) suppress(ctx, message.to_email, "unsubscribe", "reply");
		ctx.bus.emit("replies");
		ctx.bus.emit("campaigns");
		return true;
	});
}

/** Drops the quoted original so the list shows what the person actually wrote. */
export function stripQuoted(text: string): string {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	const cut = lines.findIndex(
		(line, i) =>
			/^-{2,}\s*(original message|원본 메일|원본메일|forwarded message)/i.test(line.trim()) ||
			/^(on .+ wrote:|\d{4}년 .+ 작성:)\s*$/i.test(line.trim()) ||
			(line.startsWith(">") &&
				lines.slice(i).every((rest) => rest.startsWith(">") || rest.trim() === "")),
	);
	return (cut > 0 ? lines.slice(0, cut) : lines).join("\n").trim();
}

const MAX_PER_POLL = 200;
const POLL_EVERY = 2 * MINUTE;

/** Reads new mail from each sender's inbox over IMAP, read-only. The first run only marks where to start. */
export async function pollMailboxes(
	ctx: Ctx,
	force = false,
): Promise<{ checked: number; found: number; errors: string[] }> {
	const senders = ctx.db.all<SenderRow>(
		"SELECT * FROM senders WHERE mailbox IS NOT NULL AND (? OR mailbox_checked_at IS NULL OR mailbox_checked_at < ?)",
		force,
		ctx.now() - POLL_EVERY,
	);
	let found = 0;
	const errors: string[] = [];
	for (const sender of senders) {
		try {
			found += await pollOne(ctx, sender);
			ctx.db.run(
				"UPDATE senders SET mailbox_checked_at = ?, mailbox_error = NULL WHERE id = ?",
				ctx.now(),
				sender.id,
			);
		} catch (error) {
			const message = (error as Error).message || "받은편지함을 확인하지 못했습니다";
			errors.push(`${sender.email}: ${message}`);
			ctx.db.run(
				"UPDATE senders SET mailbox_checked_at = ?, mailbox_error = ? WHERE id = ?",
				ctx.now(),
				message.slice(0, 300),
				sender.id,
			);
		}
	}
	return { checked: senders.length, found, errors };
}

async function pollOne(ctx: Ctx, sender: SenderRow): Promise<number> {
	const client = imapClient(ctx.box.open<MailboxConfig>(sender.mailbox as string));
	client.on("error", () => {});
	let found = 0;
	try {
		await client.connect();
		const lock = await client.getMailboxLock("INBOX", { readOnly: true });
		try {
			if (!client.mailbox) return 0;
			const validity = String(client.mailbox.uidValidity);
			const cursor = sender.mailbox_cursor
				? (JSON.parse(sender.mailbox_cursor) as { validity: string; next: number })
				: null;
			let next = client.mailbox.uidNext;
			if (cursor && cursor.validity === validity && next > cursor.next) {
				const until = Math.min(next, cursor.next + MAX_PER_POLL);
				for await (const item of client.fetch(
					`${cursor.next}:${until - 1}`,
					{ uid: true, internalDate: true, source: { start: 0, maxLength: 256 * 1024 } },
					{ uid: true },
				)) {
					if (!item.source || item.uid < cursor.next) continue;
					const mail = await parseInbound(
						item.source,
						item.internalDate ? new Date(item.internalDate).getTime() : ctx.now(),
					);
					if (mail && mail.from !== sender.email && recordInbound(ctx, mail)) found++;
				}
				next = until;
			}
			ctx.db.run(
				"UPDATE senders SET mailbox_cursor = ? WHERE id = ?",
				JSON.stringify({ validity, next }),
				sender.id,
			);
		} finally {
			lock.release();
		}
		await client.logout();
	} finally {
		client.close();
	}
	return found;
}

export async function parseInbound(
	source: Uint8Array | string,
	at: number,
): Promise<InboundMail | null> {
	const mail = await PostalMime.parse(source);
	const from = mail.from?.address;
	if (!from) return null;
	const header = (name: string) => mail.headers.find((h) => h.key === name)?.value ?? "";
	const subject = mail.subject ?? "";
	const auto =
		(header("auto-submitted") !== "" && !/^no$/i.test(header("auto-submitted").trim())) ||
		header("x-autoreply") !== "" ||
		header("x-autorespond") !== "" ||
		/^(bulk|auto_reply|junk)$/i.test(header("precedence").trim()) ||
		/^(mailer-daemon|postmaster|no-?reply)@/i.test(from) ||
		/^(automatic reply|auto:|out of office|부재중|자동\s?(응답|회신))/i.test(subject.trim());
	return {
		id: mail.messageId ? stripAngles(mail.messageId) : `${from}:${at}:${subject}`,
		from: normalizeEmail(from),
		fromName: mail.from?.name,
		subject,
		text: stripQuoted(mail.text ?? (mail.html ?? "").replace(/<[^>]+>/g, " ")),
		references: `${mail.inReplyTo ?? ""} ${mail.references ?? ""}`.match(/<[^<>\s]+>/g) ?? [],
		auto,
		at,
	};
}

interface ReplyRow {
	id: string;
	message_id: string | null;
	campaign_id: string | null;
	campaign_name: string | null;
	contact_id: string | null;
	from_email: string;
	from_name: string;
	subject: string;
	text: string;
	auto: number;
	read: number;
	received_at: number;
}

const SELECT =
	"SELECT r.*, c.name AS campaign_name FROM replies r LEFT JOIN campaigns c ON c.id = r.campaign_id";

function toReply(row: ReplyRow): Reply {
	return {
		id: row.id,
		messageId: row.message_id,
		campaignId: row.campaign_id,
		campaignName: row.campaign_name,
		contactId: row.contact_id,
		from: row.from_email,
		fromName: row.from_name,
		subject: row.subject,
		text: row.text,
		auto: Boolean(row.auto),
		read: Boolean(row.read),
		receivedAt: row.received_at,
	};
}

export function listReplies(
	ctx: Ctx,
	filter: string,
	limit: number,
	offset: number,
): { items: Reply[]; total: number } {
	const where =
		filter === "auto"
			? "r.auto = 1"
			: filter === "unread"
				? "r.auto = 0 AND r.read = 0"
				: "r.auto = 0";
	const total =
		ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM replies r WHERE ${where}`)?.n ?? 0;
	const rows = ctx.db.all<ReplyRow>(
		`${SELECT} WHERE ${where} ORDER BY r.received_at DESC, r.id LIMIT ? OFFSET ?`,
		limit,
		offset,
	);
	return { total, items: rows.map(toReply) };
}

export function markReply(ctx: Ctx, id: string, read: boolean): Reply {
	if (!ctx.db.run("UPDATE replies SET read = ? WHERE id = ?", read, id)) notFound("답장");
	ctx.bus.emit("replies");
	return toReply(ctx.db.get<ReplyRow>(`${SELECT} WHERE r.id = ?`, id) as ReplyRow);
}
