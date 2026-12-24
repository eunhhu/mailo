import { domainOf, headerSafe, isEmail, normalizeEmail, parseAddress } from "../lib/email";
import { newId } from "../lib/ids";
import type {
	Address,
	Attachment,
	BodyFormat,
	MessageDetail,
	MessageStatus,
	MessageSummary,
	Stream,
} from "../shared/types";
import { type ContactRow, contactVariables } from "./contacts";
import { type Ctx, UserError, notFound } from "./ctx";
import { compose } from "./render";
import type { SenderRow } from "./senders";

export interface MessageRow {
	id: string;
	idempotency_key: string;
	stream: Stream;
	priority: number;
	status: MessageStatus;
	campaign_id: string | null;
	enrollment_id: string | null;
	step_id: string | null;
	variant_id: string | null;
	contact_id: string | null;
	sender_id: string | null;
	to_email: string;
	to_name: string | null;
	from_email: string;
	from_name: string | null;
	reply_to: string | null;
	subject: string;
	html: string | null;
	text: string;
	headers: string;
	tags: string;
	attachments: string | null;
	send_at: number;
	attempts: number;
	pinned_connection_id: string | null;
	batch_id: string | null;
	connection_id: string | null;
	provider_message_id: string | null;
	rfc_message_id: string | null;
	error: string | null;
	hold_reason: string | null;
	worker_id: string | null;
	lease_until: number | null;
	created_at: number;
	sent_at: number | null;
	delivered_at: number | null;
	opened_at: number | null;
	clicked_at: number | null;
	replied_at: number | null;
}

/** Password resets must not wait behind a ten-thousand-row campaign. */
const PRIORITY: Record<Stream, number> = { transactional: 100, marketing: 50, cold: 10 };

export interface EnqueueInput {
	id: string;
	idempotencyKey: string;
	stream: Stream;
	to: Address;
	sender: SenderRow;
	replyTo?: string | null;
	subject: string;
	html: string | null;
	text: string;
	headers?: Record<string, string>;
	tags?: string[];
	attachments?: Attachment[];
	sendAt?: number;
	campaignId?: string;
	enrollmentId?: string;
	stepId?: string;
	variantId?: string;
	contactId?: string | null;
}

/** Returns false when the key was used before. The unique index makes a repeat a no-op, not a second mail. */
export function enqueue(ctx: Ctx, input: EnqueueInput): boolean {
	const now = ctx.now();
	const inserted = ctx.db.run(
		`INSERT INTO messages (id, idempotency_key, stream, priority, status, campaign_id, enrollment_id, step_id, variant_id,
			contact_id, sender_id, to_email, to_name, to_domain, from_email, from_name, reply_to, subject, html, text, headers,
			tags, attachments, send_at, created_at)
		 VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (idempotency_key) DO NOTHING`,
		input.id,
		input.idempotencyKey,
		input.stream,
		PRIORITY[input.stream],
		input.campaignId,
		input.enrollmentId,
		input.stepId,
		input.variantId,
		input.contactId,
		input.sender.id,
		input.to.email,
		input.to.name,
		domainOf(input.to.email),
		input.sender.email,
		input.sender.name || null,
		input.replyTo ?? input.sender.reply_to,
		input.subject,
		input.html,
		input.text,
		JSON.stringify(input.headers ?? {}),
		JSON.stringify(input.tags ?? []),
		input.attachments?.length ? JSON.stringify(input.attachments) : null,
		input.sendAt ?? now,
		now,
	);
	if (inserted) ctx.bus.emit("messages");
	return inserted > 0;
}

export function senderVariables(sender: SenderRow): Record<string, string> {
	return {
		"sender.name": sender.name,
		"sender.email": sender.email,
		"sender.reply_to": sender.reply_to || sender.email,
		"sender.signature": sender.signature,
	};
}

export interface DirectInput {
	from: string;
	to: string[];
	subject?: string;
	body?: string;
	/** Used as-is next to `body` when a caller supplies both versions. */
	html?: string;
	text?: string;
	format?: BodyFormat;
	templateId?: string;
	variables?: Record<string, string>;
	adLabel?: boolean;
	stream?: Stream;
	tags?: string[];
	replyTo?: string;
	headers?: Record<string, string>;
	attachments?: Attachment[];
	sendAt?: number;
	idempotencyKey?: string;
}

const RESERVED_HEADERS = new Set([
	"from",
	"to",
	"cc",
	"bcc",
	"subject",
	"reply-to",
	"date",
	"message-id",
	"mime-version",
	"sender",
	"return-path",
	"received",
	"dkim-signature",
	"content-type",
	"content-transfer-encoding",
	"list-unsubscribe",
	"list-unsubscribe-post",
]);

function cleanHeaders(headers: Record<string, string>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers)) {
		if (!/^[A-Za-z0-9-]{1,100}$/.test(name))
			throw new UserError(`헤더 이름이 올바르지 않습니다: ${name}`);
		if (RESERVED_HEADERS.has(name.toLowerCase()))
			throw new UserError(`직접 지정할 수 없는 헤더입니다: ${name}`);
		out[name] = headerSafe(String(value));
	}
	return out;
}

const MAX_RECIPIENTS = 100;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** One-off mail from the composer and the API. Each recipient gets their own message. */
export function sendDirect(
	ctx: Ctx,
	input: DirectInput,
): { id: string; to: string; status: string }[] {
	const from = normalizeEmail(parseAddress(input.from)?.email ?? input.from);
	const sender =
		ctx.db.get<SenderRow>("SELECT * FROM senders WHERE id = ? OR email = ?", input.from, from) ??
		(() => {
			throw new UserError("등록되지 않은 발신 주소입니다. 발신 주소 메뉴에서 먼저 등록하세요", 422);
		})();
	const template = input.templateId
		? (ctx.db.get<{ subject: string; body: string; format: BodyFormat }>(
				"SELECT subject, body, format FROM templates WHERE id = ?",
				input.templateId,
			) ?? notFound("템플릿"))
		: null;
	const subject = input.subject ?? template?.subject ?? "";
	const format: BodyFormat = input.html ? "html" : (template?.format ?? input.format ?? "text");
	const body = input.html ?? input.body ?? input.text ?? template?.body ?? "";
	if (!subject.trim()) throw new UserError("제목을 입력하세요");
	if (!body.trim()) throw new UserError("본문을 입력하세요");
	if (input.to.length === 0) throw new UserError("받는 사람을 입력하세요");
	if (input.to.length > MAX_RECIPIENTS)
		throw new UserError(
			`한 번에 ${MAX_RECIPIENTS}명까지 보낼 수 있습니다. 더 많으면 캠페인을 쓰세요`,
		);
	if (input.replyTo && !isEmail(normalizeEmail(input.replyTo)))
		throw new UserError("회신 주소 형식이 올바르지 않습니다");
	const bytes = (input.attachments ?? []).reduce((sum, a) => sum + a.content.length * 0.75, 0);
	if (bytes > MAX_ATTACHMENT_BYTES)
		throw new UserError("첨부 파일은 합쳐서 10MB까지 보낼 수 있습니다");

	const stream = input.stream ?? "transactional";
	const headers = cleanHeaders(input.headers ?? {});
	const recipients = new Map<string, Address>();
	for (const raw of input.to) {
		const address = parseAddress(raw);
		if (!address) throw new UserError(`이메일 형식이 올바르지 않습니다: ${raw}`);
		recipients.set(address.email, address);
	}

	return ctx.db.tx(() =>
		[...recipients.values()].map((to) => {
			const id = newId("msg", ctx.now());
			const key = input.idempotencyKey ? `api:${input.idempotencyKey}:${to.email}` : id;
			const contact = ctx.db.get<ContactRow>("SELECT * FROM contacts WHERE email = ?", to.email);
			const composed = compose(ctx, {
				messageId: id,
				stream,
				subject,
				body,
				format,
				variables: {
					email: to.email,
					name: to.name,
					...(contact ? contactVariables(contact) : {}),
					...senderVariables(sender),
					...input.variables,
				},
				adLabel: input.adLabel,
			});
			if (composed.missing.length > 0) {
				throw new UserError(
					`${to.email}: 값이 없는 변수가 있습니다 (${composed.missing.join(", ")})`,
					422,
				);
			}
			const fresh = enqueue(ctx, {
				id,
				idempotencyKey: key,
				stream,
				to,
				sender,
				replyTo: input.replyTo ? normalizeEmail(input.replyTo) : undefined,
				subject: composed.subject,
				html: composed.html,
				text: input.html && input.text ? input.text : composed.text,
				headers: { ...headers, ...composed.headers },
				tags: input.tags,
				attachments: input.attachments,
				sendAt: input.sendAt,
				contactId: contact?.id,
			});
			if (fresh) return { id, to: to.email, status: "queued" };
			const existing = ctx.db.get<{ id: string; status: string }>(
				"SELECT id, status FROM messages WHERE idempotency_key = ?",
				key,
			);
			return { id: existing?.id ?? id, to: to.email, status: existing?.status ?? "queued" };
		}),
	);
}

interface JoinedRow extends MessageRow {
	campaign_name: string | null;
	connection_name: string | null;
	provider: string | null;
}

const SELECT = `SELECT m.*, c.name AS campaign_name, k.name AS connection_name, k.provider AS provider
	FROM messages m LEFT JOIN campaigns c ON c.id = m.campaign_id LEFT JOIN connections k ON k.id = m.connection_id`;

function toSummary(row: JoinedRow): MessageSummary {
	return {
		id: row.id,
		stream: row.stream,
		status: row.status,
		campaignId: row.campaign_id,
		campaignName: row.campaign_name,
		contactId: row.contact_id,
		to: row.to_email,
		from: row.from_email,
		subject: row.subject,
		connectionId: row.connection_id,
		connectionName: row.connection_name,
		provider: row.provider,
		error: row.error,
		holdReason: row.status === "queued" ? row.hold_reason : null,
		sendAt: row.send_at,
		createdAt: row.created_at,
		sentAt: row.sent_at,
		deliveredAt: row.delivered_at,
		openedAt: row.opened_at,
		clickedAt: row.clicked_at,
		repliedAt: row.replied_at,
	};
}

export interface MessageFilter {
	query?: string;
	status?: string;
	stream?: string;
	campaignId?: string;
	connectionId?: string;
	contactId?: string;
	limit: number;
	offset: number;
}

export function listMessages(
	ctx: Ctx,
	filter: MessageFilter,
): { items: MessageSummary[]; total: number } {
	const where: string[] = ["1 = 1"];
	const params: (string | number)[] = [];
	const equals: [string, string | undefined][] = [
		["m.stream", filter.stream],
		["m.campaign_id", filter.campaignId],
		["m.connection_id", filter.connectionId],
		["m.contact_id", filter.contactId],
	];
	for (const [column, value] of equals) {
		if (!value) continue;
		where.push(`${column} = ?`);
		params.push(value);
	}
	if (filter.status === "held") where.push("m.status = 'queued' AND m.hold_reason IS NOT NULL");
	else if (filter.status === "engaged")
		where.push("(m.opened_at IS NOT NULL OR m.clicked_at IS NOT NULL OR m.replied_at IS NOT NULL)");
	else if (filter.status) {
		where.push("m.status = ?");
		params.push(filter.status);
	}
	if (filter.query?.trim()) {
		const like = `%${filter.query.trim().replace(/[\\%_]/g, "\\$&")}%`;
		where.push("(m.to_email LIKE ? ESCAPE '\\' OR m.subject LIKE ? ESCAPE '\\' OR m.id = ?)");
		params.push(like, like, filter.query.trim());
	}
	const clause = where.join(" AND ");
	const total = ctx.db.get<{ n: number }>(
		`SELECT COUNT(*) AS n FROM messages m WHERE ${clause}`,
		...params,
	);
	const rows = ctx.db.all<JoinedRow>(
		`${SELECT} WHERE ${clause} ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?`,
		...params,
		filter.limit,
		filter.offset,
	);
	return { items: rows.map(toSummary), total: total?.n ?? 0 };
}

export function getMessage(ctx: Ctx, id: string): MessageDetail {
	const row = ctx.db.get<JoinedRow>(`${SELECT} WHERE m.id = ?`, id) ?? notFound("메시지");
	const attempts = ctx.db.all<{
		id: string;
		name: string | null;
		provider: string | null;
		started_at: number;
		finished_at: number | null;
		outcome: string | null;
		code: string | null;
		error: string | null;
		trace: string | null;
	}>(
		`SELECT a.*, k.name, k.provider FROM attempts a LEFT JOIN connections k ON k.id = a.connection_id
		 WHERE a.message_id = ? ORDER BY a.started_at, a.rowid`,
		id,
	);
	const events = ctx.db.all<{
		id: string;
		type: string;
		at: number;
		detail: string | null;
		bot: number;
	}>("SELECT id, type, at, detail, bot FROM events WHERE message_id = ? ORDER BY at, rowid", id);
	return {
		...toSummary(row),
		html: row.html,
		text: row.text,
		headers: JSON.parse(row.headers),
		tags: JSON.parse(row.tags),
		providerMessageId: row.provider_message_id,
		rfcMessageId: row.rfc_message_id,
		attempts: attempts.map((a) => ({
			id: a.id,
			connectionName: a.name ?? "삭제된 서비스",
			provider: a.provider ?? "",
			startedAt: a.started_at,
			finishedAt: a.finished_at,
			outcome: a.outcome,
			code: a.code,
			error: a.error,
			trace: a.trace ? JSON.parse(a.trace) : null,
		})),
		events: events.map((e) => ({ ...e, bot: Boolean(e.bot) })),
	};
}

/** Puts a stopped mail back in line. For `uncertain` this is the operator accepting a possible duplicate. */
export function retryMessage(ctx: Ctx, id: string): void {
	const changed = ctx.db.run(
		`UPDATE messages SET status = 'queued', send_at = ?1, attempts = 0, error = NULL, hold_reason = NULL,
			pinned_connection_id = NULL, batch_id = NULL, closed_at = NULL,
			-- The old key may be spent; a deliberate resend needs its own.
			idempotency_key = idempotency_key || ':r' || CAST(?1 AS TEXT)
		 WHERE id = ?2 AND status IN ('failed', 'uncertain', 'cancelled')`,
		ctx.now(),
		id,
	);
	if (!changed) throw new UserError("다시 보낼 수 있는 상태가 아닙니다", 409);
	ctx.bus.emit("messages");
}

export function cancelMessage(ctx: Ctx, id: string): void {
	const changed = ctx.db.run(
		"UPDATE messages SET status = 'cancelled', closed_at = ?, hold_reason = NULL WHERE id = ? AND status = 'queued'",
		ctx.now(),
		id,
	);
	if (!changed) throw new UserError("대기 중인 메일만 취소할 수 있습니다", 409);
	ctx.bus.emit("messages");
}

/** A real mail through one specific connection, so delivery and webhooks can be checked end to end. */
export function sendTest(
	ctx: Ctx,
	connectionId: string,
	senderId: string,
	to: string,
): MessageDetail {
	const address = parseAddress(to);
	if (!address) throw new UserError("받는 주소 형식이 올바르지 않습니다");
	const connection =
		ctx.db.get<{ name: string }>("SELECT name FROM connections WHERE id = ?", connectionId) ??
		notFound("발송 서비스");
	const sender =
		ctx.db.get<SenderRow>("SELECT * FROM senders WHERE id = ?", senderId) ?? notFound("발신 주소");
	const id = newId("msg", ctx.now());
	const composed = compose(ctx, {
		messageId: id,
		stream: "transactional",
		subject: `Mailo 테스트: ${connection.name}`,
		body: `이 메일이 보이면 **${connection.name}** 연결로 발송이 됩니다.\n\n보낸 주소: ${sender.email}\n메시지 ID: ${id}`,
		format: "text",
		variables: {},
	});
	ctx.db.tx(() => {
		enqueue(ctx, {
			id,
			idempotencyKey: id,
			stream: "transactional",
			to: address,
			sender,
			subject: composed.subject,
			html: composed.html,
			text: composed.text,
			tags: ["mailo-test"],
		});
		ctx.db.run("UPDATE messages SET pinned_connection_id = ? WHERE id = ?", connectionId, id);
	});
	return getMessage(ctx, id);
}
