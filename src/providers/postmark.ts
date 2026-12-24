import { safeEqual } from "../lib/crypto";
import { formatAddress } from "../lib/email";
import { call, parseHookJson, statusError, text } from "./http";
import {
	type Credentials,
	type EventType,
	HookRejected,
	type ProviderAdapter,
	SendError,
} from "./types";

const API = "https://api.postmarkapp.com";
export const POSTMARK_HOOK_USER = "mailo";

const EVENTS: Record<string, EventType> = {
	Delivery: "delivered",
	Bounce: "bounced",
	SpamComplaint: "complained",
	Open: "opened",
	Click: "clicked",
	SubscriptionChange: "unsubscribed",
};

const auth = (creds: Credentials) => ({
	accept: "application/json",
	"content-type": "application/json",
	"x-postmark-server-token": text(creds.server_token),
});

export const postmark: ProviderAdapter = {
	id: "postmark",
	label: "Postmark",
	tagline: "트랜잭션과 대량 메일을 스트림으로 분리합니다.",
	docsUrl: "https://postmarkapp.com/developer/api/email-api",
	keyUrl: "https://account.postmarkapp.com/servers",
	fields: [
		{ key: "server_token", label: "Server API token", type: "secret", required: true },
		{ key: "stream_transactional", label: "트랜잭션 스트림 ID", type: "text", default: "outbound" },
		{
			key: "stream_broadcast",
			label: "대량 발송 스트림 ID",
			type: "text",
			default: "broadcast",
			help: "마케팅 메일은 이 스트림으로 나갑니다.",
		},
	],
	policy: {
		cold: "consent",
		note: "동의를 받은 명단만 허용하고 구매·대여 명단을 금지합니다. 불만율 0.1%, 반송률 10%를 넘으면 해지될 수 있습니다.",
		url: "https://postmarkapp.com/terms-of-service",
	},
	defaults: { ratePerSec: 10, dailyLimit: null },
	batchSize: 1,
	idempotent: false,
	webhook: {
		mode: "basic",
		events: ["전달", "반송", "불만 신고", "수신거부"],
		steps: [
			"Postmark 서버의 메시지 스트림 → Webhooks에서 Add webhook을 누르고 아래 주소를 넣으세요.",
			"Basic auth credentials에 아래 사용자명과 비밀번호를 넣으세요. Postmark는 서명을 제공하지 않아 이 값으로 인증합니다.",
			"Delivery, Bounce, Spam complaint, Subscription change를 선택하세요.",
		],
	},

	async send(message, creds, ctx) {
		const stream =
			message.stream === "transactional" ? creds.stream_transactional : creds.stream_broadcast;
		const reply = await call(ctx, `${API}/email`, {
			method: "POST",
			headers: auth(creds),
			body: JSON.stringify({
				From: formatAddress(message.from),
				To: formatAddress(message.to),
				ReplyTo: message.replyTo || undefined,
				Subject: message.subject,
				HtmlBody: message.html ?? undefined,
				TextBody: message.text,
				Headers: Object.entries(message.headers).map(([Name, Value]) => ({ Name, Value })),
				Tag: message.tags[0],
				Metadata: { mailo_id: message.id },
				MessageStream: stream || undefined,
				TrackOpens: false,
				TrackLinks: "None",
				Attachments: message.attachments.length
					? message.attachments.map((a) => ({
							Name: a.filename,
							Content: a.content,
							ContentType: a.contentType,
						}))
					: undefined,
			}),
		});
		const code = Number(reply.json?.ErrorCode);
		const detail = text(reply.json?.Message);
		if (reply.status === 200 && code === 0)
			return { providerMessageId: text(reply.json.MessageID) };
		if (code === 406) throw new SendError("recipient", detail, { code });
		if (code === 300 && /'?To'?|recipient/i.test(detail))
			throw new SendError("recipient", detail, { code });
		if (code === 400 || code === 401 || code === 412)
			throw new SendError("sender", detail, { code });
		if (code === 10 || code === 413 || code === 1235 || code === 1236 || code === 1480) {
			throw new SendError("auth", detail, { code });
		}
		if (code === 405) throw new SendError("quota", detail, { code });
		throw statusError(reply, detail, code || undefined);
	},

	async verify(creds, ctx) {
		const reply = await call(ctx, `${API}/server`, { headers: auth(creds) });
		if (reply.status !== 200)
			return { ok: false, message: text(reply.json?.Message) || `HTTP ${reply.status}` };
		const sandbox = reply.json?.DeliveryType === "Sandbox";
		return {
			ok: true,
			message: sandbox
				? `${text(reply.json?.Name)} 서버는 Sandbox라 실제로 전달되지 않습니다`
				: `${text(reply.json?.Name)} 서버를 확인했습니다`,
		};
	},

	async parseWebhook(request, _creds, ctx) {
		const expected = Buffer.from(`${POSTMARK_HOOK_USER}:${request.hookToken}`).toString("base64");
		const given = (request.headers.get("authorization") ?? "").replace(/^Basic\s+/i, "");
		if (!safeEqual(given, expected)) throw new HookRejected("Basic auth 정보가 일치하지 않습니다");
		// biome-ignore lint/suspicious/noExplicitAny: shape is checked field by field below
		const body = parseHookJson(request.body) as any;
		let type = EVENTS[body?.RecordType];
		if (!type) return { events: [] };
		if (type === "bounced") {
			if (body.TypeCode === 2) type = "deferred";
			else if (body.TypeCode !== 1) type = "soft_bounced";
		}
		// Reactivations and bounce-driven changes arrive here too; only a real opt-out counts.
		if (
			type === "unsubscribed" &&
			!(body.SuppressSending && body.SuppressionReason === "ManualSuppression")
		) {
			return { events: [] };
		}
		const at = body.DeliveredAt ?? body.BouncedAt ?? body.ReceivedAt ?? body.ChangedAt;
		return {
			events: [
				{
					type,
					dedupeId:
						request.headers.get("x-pm-webhook-trace-id") ??
						`${body.RecordType}:${body.MessageID}:${at}`,
					at: Date.parse(at) || ctx.now(),
					mailoId: text(body.Metadata?.mailo_id) || undefined,
					providerMessageId: text(body.MessageID) || undefined,
					recipient: body.Recipient ?? body.Email,
					detail: text(body.Description || body.Details || body.OriginalLink) || undefined,
				},
			],
		};
	},
};
