import { ImapFlow } from "imapflow";
import { domainOf, isEmail, normalizeEmail } from "../lib/email";
import { newId } from "../lib/ids";
import type { DnsCheck, Sender } from "../shared/types";
import { type Ctx, UserError, notFound } from "./ctx";
import { usedToday } from "./usage";

export interface SenderRow {
	id: string;
	name: string;
	email: string;
	reply_to: string | null;
	signature: string;
	daily_limit: number | null;
	connection_ids: string;
	dns: string | null;
	mailbox: string | null;
	mailbox_cursor: string | null;
	mailbox_checked_at: number | null;
	mailbox_error: string | null;
	created_at: number;
}

export interface MailboxConfig {
	host: string;
	port: number;
	user: string;
	password: string;
}

export interface SenderInput {
	name: string;
	email: string;
	replyTo?: string | null;
	signature?: string;
	dailyLimit?: number | null;
	connectionIds?: string[];
	/** null disconnects; an empty password keeps the stored one. */
	mailbox?: { host: string; port: number; user: string; password: string } | null;
}

export function senderRow(ctx: Ctx, id: string): SenderRow {
	return ctx.db.get<SenderRow>("SELECT * FROM senders WHERE id = ?", id) ?? notFound("발신 주소");
}

export function toSender(ctx: Ctx, row: SenderRow): Sender {
	const mailbox = row.mailbox ? ctx.box.open<MailboxConfig>(row.mailbox) : null;
	return {
		id: row.id,
		name: row.name,
		email: row.email,
		replyTo: row.reply_to,
		signature: row.signature,
		dailyLimit: row.daily_limit,
		connectionIds: JSON.parse(row.connection_ids),
		dns: row.dns ? JSON.parse(row.dns) : null,
		mailbox: mailbox
			? {
					host: mailbox.host,
					port: mailbox.port,
					user: mailbox.user,
					lastCheckedAt: row.mailbox_checked_at,
					error: row.mailbox_error,
				}
			: null,
		sentToday: usedToday(ctx, `sender:${row.id}`),
		createdAt: row.created_at,
	};
}

export function listSenders(ctx: Ctx): Sender[] {
	return ctx.db
		.all<SenderRow>("SELECT * FROM senders ORDER BY created_at")
		.map((row) => toSender(ctx, row));
}

export function imapClient(config: MailboxConfig): ImapFlow {
	return new ImapFlow({
		host: config.host,
		port: config.port,
		secure: config.port === 993,
		auth: { user: config.user, pass: config.password },
		logger: false,
		connectionTimeout: 15_000,
		greetingTimeout: 10_000,
		socketTimeout: 60_000,
	});
}

export async function testMailbox(
	ctx: Ctx,
	input: MailboxConfig,
	senderId?: string,
): Promise<{ ok: boolean; message: string }> {
	const config = withStoredPassword(ctx, input, senderId);
	const client = imapClient(config);
	// Without a listener a socket error after connect would take the process down.
	client.on("error", () => {});
	try {
		await client.connect();
		const lock = await client.getMailboxLock("INBOX", { readOnly: true });
		const count = client.mailbox ? client.mailbox.exists : 0;
		lock.release();
		await client.logout();
		return { ok: true, message: `받은편지함에 연결했습니다 (${count.toLocaleString("ko-KR")}통)` };
	} catch (error) {
		client.close();
		const failure = error as Error & { responseText?: string; authenticationFailed?: boolean };
		return {
			ok: false,
			message: failure.authenticationFailed
				? "로그인이 거부되었습니다. 앱 비밀번호와 IMAP 사용 설정을 확인하세요"
				: failure.responseText || failure.message,
		};
	}
}

function withStoredPassword(ctx: Ctx, input: MailboxConfig, senderId?: string): MailboxConfig {
	if (input.password || !senderId) return input;
	const stored = senderRow(ctx, senderId).mailbox;
	return { ...input, password: stored ? ctx.box.open<MailboxConfig>(stored).password : "" };
}

export function saveSender(ctx: Ctx, input: SenderInput, id?: string): Sender {
	const email = normalizeEmail(input.email);
	if (!isEmail(email)) throw new UserError("이메일 형식이 올바르지 않습니다");
	if (input.replyTo && !isEmail(normalizeEmail(input.replyTo)))
		throw new UserError("회신 주소 형식이 올바르지 않습니다");
	const clash = ctx.db.get<{ id: string }>("SELECT id FROM senders WHERE email = ?", email);
	if (clash && clash.id !== id) throw new UserError("이미 등록된 발신 주소입니다", 409);

	const existing = id ? senderRow(ctx, id) : null;
	let mailbox = existing?.mailbox ?? null;
	let cursor = existing?.mailbox_cursor ?? null;
	if (input.mailbox === null) {
		mailbox = null;
		cursor = null;
	} else if (input.mailbox) {
		const next = withStoredPassword(ctx, input.mailbox, id);
		const before = mailbox ? ctx.box.open<MailboxConfig>(mailbox) : null;
		if (before?.host !== next.host || before?.user !== next.user) cursor = null;
		mailbox = ctx.box.seal(next);
	}
	const senderId = id ?? newId("snd", ctx.now());
	const values = [
		input.name.trim(),
		email,
		input.replyTo ? normalizeEmail(input.replyTo) : null,
		input.signature ?? existing?.signature ?? "",
		input.dailyLimit !== undefined ? input.dailyLimit : (existing?.daily_limit ?? null),
		JSON.stringify(input.connectionIds ?? (existing ? JSON.parse(existing.connection_ids) : [])),
		mailbox,
		cursor,
	] as const;
	if (existing) {
		ctx.db.run(
			`UPDATE senders SET name = ?, email = ?, reply_to = ?, signature = ?, daily_limit = ?, connection_ids = ?,
				mailbox = ?, mailbox_cursor = ?, mailbox_error = NULL, dns = CASE WHEN email = ? THEN dns ELSE NULL END WHERE id = ?`,
			...values,
			email,
			senderId,
		);
	} else {
		ctx.db.run(
			`INSERT INTO senders (name, email, reply_to, signature, daily_limit, connection_ids, mailbox, mailbox_cursor, id, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			...values,
			senderId,
			ctx.now(),
		);
	}
	return toSender(ctx, senderRow(ctx, senderId));
}

export function deleteSender(ctx: Ctx, id: string): void {
	senderRow(ctx, id);
	const busy = ctx.db.get<{ name: string }>(
		`SELECT name FROM campaigns WHERE status IN ('running', 'scheduled', 'paused')
		 AND EXISTS (SELECT 1 FROM json_each(sender_ids) WHERE value = ?) LIMIT 1`,
		id,
	);
	if (busy) throw new UserError(`진행 중인 캠페인 “${busy.name}”에서 쓰고 있습니다`, 409);
	ctx.db.run("DELETE FROM senders WHERE id = ?", id);
}

/**
 * Checks what a receiver can see without knowing the DKIM selector.
 * DKIM itself is confirmed by the vendor's own domain status, shown on the connection.
 */
export async function checkSenderDns(ctx: Ctx, id: string): Promise<Sender> {
	const row = senderRow(ctx, id);
	const domain = domainOf(row.email);
	const txt = (name: string) => ctx.resolver.txt(name).catch(() => [] as string[]);
	const organization = domain
		.split(".")
		.slice(-(/\.(co|or|go|ac|ne|re|pe)\.[a-z]{2}$/.test(domain) ? 3 : 2))
		.join(".");
	const [root, own, parent, mx] = await Promise.all([
		txt(domain),
		txt(`_dmarc.${domain}`),
		organization === domain ? Promise.resolve([]) : txt(`_dmarc.${organization}`),
		ctx.resolver.mx(domain).catch(() => [] as string[]),
	]);
	const spf = root.find((value) => /^v=spf1\b/i.test(value)) ?? null;
	const dmarc = [...own, ...parent].find((value) => /^v=DMARC1\b/i.test(value)) ?? null;
	const check: DnsCheck = {
		checkedAt: ctx.now(),
		spf: { ok: spf !== null, value: spf },
		dmarc: { ok: dmarc !== null, value: dmarc, policy: dmarc?.match(/\bp=(\w+)/i)?.[1] ?? null },
		mx: { ok: mx.length > 0, value: mx[0] ?? null },
	};
	ctx.db.run("UPDATE senders SET dns = ? WHERE id = ?", JSON.stringify(check), id);
	return toSender(ctx, senderRow(ctx, id));
}
