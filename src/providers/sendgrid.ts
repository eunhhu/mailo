import { createPublicKey, verify as verifySignature } from "node:crypto";
import { stripAngles } from "../lib/email";
import { assertFresh, call, omitHeaders, parseHookJson, statusError, text } from "./http";
import {
	type Credentials,
	type EventType,
	HookRejected,
	type ProviderAdapter,
	type ProviderEvent,
	SendError,
} from "./types";

const RESERVED = [
	"x-sg-id",
	"x-sg-eid",
	"received",
	"dkim-signature",
	"content-type",
	"content-transfer-encoding",
	"to",
	"from",
	"subject",
	"reply-to",
	"cc",
	"bcc",
];

const EVENTS: Record<string, EventType> = {
	processed: "accepted",
	delivered: "delivered",
	deferred: "deferred",
	bounce: "bounced",
	dropped: "failed",
	open: "opened",
	click: "clicked",
	spamreport: "complained",
	unsubscribe: "unsubscribed",
	group_unsubscribe: "unsubscribed",
};

const host = (creds: Credentials) =>
	creds.region === "eu" ? "https://api.eu.sendgrid.com" : "https://api.sendgrid.com";
const auth = (creds: Credentials) => ({
	authorization: `Bearer ${creds.api_key}`,
	"content-type": "application/json",
});

export const sendgrid: ProviderAdapter = {
	id: "sendgrid",
	label: "SendGrid",
	tagline: "대규모 발송 인프라. IP 풀과 서브유저를 지원합니다.",
	docsUrl: "https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send",
	keyUrl: "https://app.sendgrid.com/settings/api_keys",
	fields: [
		{
			key: "api_key",
			label: "API 키",
			type: "secret",
			required: true,
			placeholder: "SG.…",
			help: "Restricted Access에서 Mail Send 권한이 필요합니다.",
		},
		{
			key: "region",
			label: "리전",
			type: "select",
			default: "global",
			options: [
				{ value: "global", label: "Global" },
				{ value: "eu", label: "EU 서브유저" },
			],
		},
		{
			key: "ip_pool",
			label: "IP 풀",
			type: "text",
			placeholder: "비워 두면 기본 풀",
			help: "전용 IP를 쓸 때만 입력하세요.",
		},
	],
	policy: {
		cold: "consent",
		note: "약관은 동의 관련 법을 위반하는 발송을 금지합니다. 콜드메일을 허용한다는 문구는 확인되지 않았습니다.",
		url: "https://www.twilio.com/en-us/legal/aup",
	},
	defaults: { ratePerSec: 20, dailyLimit: null },
	batchSize: 1,
	idempotent: false,
	webhook: {
		mode: "signed",
		field: {
			key: "webhook_secret",
			label: "Verification key",
			type: "secret",
			help: "Signature Verification을 켜면 나오는 공개 키입니다.",
		},
		events: ["전달", "반송", "불만 신고", "수신거부", "지연"],
		steps: [
			"SendGrid의 Settings → Mail Settings → Event Webhooks에서 새 웹훅을 만들고 아래 주소를 넣으세요.",
			"Delivered, Deferred, Bounced, Dropped, Spam Reports, Unsubscribed를 선택하세요.",
			"Signature Verification을 켜고 Verification key를 아래 칸에 저장하세요.",
		],
	},

	async send(message, creds, ctx) {
		const reply = await call(ctx, `${host(creds)}/v3/mail/send`, {
			method: "POST",
			headers: auth(creds),
			body: JSON.stringify({
				personalizations: [{ to: [{ email: message.to.email, name: message.to.name }] }],
				from: { email: message.from.email, name: message.from.name },
				reply_to: message.replyTo ? { email: message.replyTo } : undefined,
				subject: message.subject,
				// Plain text has to come first or the API refuses the request.
				content: [
					{ type: "text/plain", value: message.text },
					...(message.html ? [{ type: "text/html", value: message.html }] : []),
				],
				attachments: message.attachments.length
					? message.attachments.map((a) => ({
							content: a.content,
							filename: a.filename,
							type: a.contentType,
							disposition: "attachment",
						}))
					: undefined,
				headers: omitHeaders(message.headers, RESERVED),
				categories: [message.stream, ...message.tags].slice(0, 10),
				custom_args: { mailo_id: message.id },
				ip_pool_name: creds.ip_pool || undefined,
				tracking_settings: {
					click_tracking: { enable: false, enable_text: false },
					open_tracking: { enable: false },
					subscription_tracking: { enable: false },
				},
			}),
		});
		if (reply.status === 202) {
			return { providerMessageId: reply.headers.get("x-message-id") ?? message.id };
		}
		const first = reply.json?.errors?.[0];
		const detail = text(first?.message);
		if (/verified sender identity/i.test(detail))
			throw new SendError("sender", detail, { code: reply.status });
		if (/maximum credits exceeded/i.test(detail))
			throw new SendError("quota", detail, { code: reply.status });
		if (reply.status === 400 && /personalizations\.\d+\.to/.test(text(first?.field))) {
			throw new SendError("recipient", detail, { code: 400 });
		}
		if (reply.status === 429) {
			const reset = Number(reply.headers.get("x-ratelimit-reset")) * 1000;
			throw new SendError("rate_limited", detail || "요청 한도를 넘었습니다", {
				code: 429,
				retryAfterMs: reset ? Math.max(1000, reset - ctx.now()) : undefined,
			});
		}
		throw statusError(reply, detail);
	},

	async verify(creds, ctx) {
		const reply = await call(ctx, `${host(creds)}/v3/scopes`, { headers: auth(creds) });
		if (reply.status !== 200) {
			return {
				ok: false,
				message: text(reply.json?.errors?.[0]?.message) || `HTTP ${reply.status}`,
			};
		}
		const scopes: string[] = reply.json?.scopes ?? [];
		if (!scopes.includes("mail.send")) {
			return { ok: false, message: "키는 유효하지만 Mail Send 권한이 없습니다" };
		}
		return { ok: true, message: "Mail Send 권한을 확인했습니다" };
	},

	async parseWebhook(request, creds, ctx) {
		const key = text(creds.webhook_secret).replace(/-----[^-]+-----|\s/g, "");
		if (!key) throw new HookRejected("Verification key가 등록되지 않았습니다");
		const signature = request.headers.get("x-twilio-email-event-webhook-signature") ?? "";
		const timestamp = request.headers.get("x-twilio-email-event-webhook-timestamp") ?? "";
		let valid = false;
		try {
			const publicKey = createPublicKey({
				key: Buffer.from(key, "base64"),
				format: "der",
				type: "spki",
			});
			valid = verifySignature(
				"sha256",
				Buffer.from(timestamp + request.body),
				publicKey,
				Buffer.from(signature, "base64"),
			);
		} catch {
			throw new HookRejected("Verification key 형식이 올바르지 않습니다");
		}
		if (!valid) throw new HookRejected("서명이 일치하지 않습니다");
		assertFresh(Number(timestamp), ctx.now());

		const events: ProviderEvent[] = [];
		// biome-ignore lint/suspicious/noExplicitAny: shape is checked field by field below
		for (const item of parseHookJson(request.body) as any[]) {
			let type = EVENTS[item.event];
			if (!type) continue;
			if (item.event === "bounce" && item.type === "blocked") type = "soft_bounced";
			events.push({
				type,
				dedupeId: text(item.sg_event_id),
				at: Number(item.timestamp) * 1000 || ctx.now(),
				mailoId: text(item.mailo_id) || undefined,
				// `sg_message_id` is the X-Message-Id we stored plus a routing suffix.
				providerMessageId: text(item.sg_message_id).split(".")[0] || undefined,
				rfcMessageId: item["smtp-id"] ? stripAngles(item["smtp-id"]) : undefined,
				recipient: item.email,
				detail: text(item.reason || item.response || item.url) || undefined,
				bot: Boolean(item.sg_machine_open),
			});
		}
		return { events };
	},
};
