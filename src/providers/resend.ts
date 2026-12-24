import { createHmac } from "node:crypto";
import { safeEqual } from "../lib/crypto";
import { formatAddress, stripAngles } from "../lib/email";
import type { ProviderDomain } from "../shared/types";
import {
	type HttpReply,
	assertFresh,
	call,
	parseHookJson,
	retryAfter,
	statusError,
	text,
} from "./http";
import {
	type AdapterContext,
	type Credentials,
	type EventType,
	HookRejected,
	type OutboundMessage,
	type ProviderAdapter,
	SendError,
} from "./types";

const API = "https://api.resend.com";

const EVENTS: Record<string, EventType> = {
	"email.sent": "accepted",
	"email.delivered": "delivered",
	"email.delivery_delayed": "deferred",
	"email.bounced": "bounced",
	"email.complained": "complained",
	"email.opened": "opened",
	"email.clicked": "clicked",
	"email.failed": "failed",
	"email.suppressed": "failed",
};

const HOOK_EVENTS = [
	"email.delivered",
	"email.delivery_delayed",
	"email.bounced",
	"email.complained",
	"email.failed",
	"email.suppressed",
	"email.sent",
];

interface ResendDomain {
	id: string;
	name: string;
	status: string;
	records?: {
		record: string;
		type: string;
		name: string;
		value: string;
		priority?: number;
		status: string;
	}[];
}

function toDomain(domain: ResendDomain): ProviderDomain {
	return {
		id: domain.id,
		name: domain.name,
		status: domain.status,
		verified: domain.status === "verified",
		records: (domain.records ?? []).map((record) => ({
			purpose: record.record,
			type: record.type,
			name: record.name,
			value: record.value,
			priority: record.priority ?? null,
			status: record.status,
		})),
	};
}

/** Must stay deterministic: a retry under the same idempotency key has to repeat the body byte for byte. */
function toPayload(message: OutboundMessage) {
	return {
		from: formatAddress(message.from),
		to: [message.to.email],
		reply_to: message.replyTo || undefined,
		subject: message.subject,
		html: message.html ?? undefined,
		text: message.text,
		headers: message.headers,
		attachments: message.attachments.length
			? message.attachments.map((a) => ({
					filename: a.filename,
					content: a.content,
					content_type: a.contentType,
				}))
			: undefined,
		tags: [
			{ name: "mailo_id", value: message.id },
			{ name: "stream", value: message.stream },
		],
	};
}

function toError(reply: HttpReply): SendError {
	const name = text(reply.json?.name);
	const detail = text(reply.json?.message);
	const code = name || reply.status;
	const wait = retryAfter(reply.headers);
	if (
		name === "daily_quota_exceeded" ||
		name === "monthly_quota_exceeded" ||
		name === "email_above_quota"
	) {
		return new SendError("quota", detail, { code, retryAfterMs: wait });
	}
	if (name === "concurrent_idempotent_requests")
		return new SendError("unknown", detail, { code, retryAfterMs: 5000 });
	// The key was already spent on a different body, so some version of this mail has gone out.
	if (name === "invalid_idempotent_request")
		return new SendError("unknown", detail, { code, final: true });
	if (/domain is not verified|testing emails/i.test(detail))
		return new SendError("sender", detail, { code });
	// A failed request isn't stored under its key, so repeating it is safe and settles whether it went through.
	if (reply.status >= 500)
		return new SendError("unknown", detail || `HTTP ${reply.status}`, { code });
	if (reply.status === 422 && /`to`/i.test(detail))
		return new SendError("recipient", detail, { code });
	return statusError(reply, detail, code);
}

async function manage(
	ctx: AdapterContext,
	creds: Credentials,
	method: string,
	path: string,
	body?: unknown,
): Promise<HttpReply> {
	const reply = await call(ctx, `${API}${path}`, {
		method,
		headers: auth(creds),
		body: body ? JSON.stringify(body) : undefined,
	});
	if (reply.status >= 200 && reply.status < 300) return reply;
	if (text(reply.json?.name) === "restricted_api_key") {
		throw new SendError("auth", "발송 전용 키로는 할 수 없습니다. Full access 키로 바꿔 주세요", {
			code: reply.status,
		});
	}
	throw statusError(reply, text(reply.json?.message));
}

function auth(creds: Credentials): Record<string, string> {
	return { authorization: `Bearer ${creds.api_key}`, "content-type": "application/json" };
}

export const resend: ProviderAdapter = {
	id: "resend",
	label: "Resend",
	tagline: "한 번에 100통씩 묶어 보내고, 재시도해도 중복 발송되지 않습니다.",
	docsUrl: "https://resend.com/docs/api-reference/emails/send-email",
	keyUrl: "https://resend.com/api-keys",
	fields: [
		{
			key: "api_key",
			label: "API 키",
			type: "secret",
			required: true,
			placeholder: "re_…",
			help: "Full access 키를 권장합니다. 도메인 확인과 웹훅 등록까지 앱에서 끝낼 수 있습니다. Sending access 키로는 발송만 됩니다.",
		},
	],
	policy: {
		cold: "prohibited",
		note: "약관이 콜드 아웃리치와 구매한 명단 발송을 명시적으로 금지합니다. 불만율 0.08%, 반송률 4% 미만을 요구합니다.",
		url: "https://resend.com/legal/acceptable-use",
	},
	// The account limit is 10 requests per second per team; half of it leaves room for other apps on the same team.
	defaults: { ratePerSec: 5, dailyLimit: null },
	batchSize: 100,
	idempotent: true,
	webhook: {
		mode: "signed",
		auto: true,
		field: {
			key: "webhook_secret",
			label: "Signing secret",
			type: "secret",
			placeholder: "whsec_…",
		},
		events: ["전달", "반송", "불만 신고", "지연", "실패"],
		steps: [
			"Resend의 Webhooks에서 Add Webhook을 누르고 아래 주소를 붙여 넣으세요.",
			"email.delivered, email.bounced, email.complained, email.delivery_delayed, email.failed, email.suppressed를 선택하세요.",
			"만들어진 Signing secret을 아래 칸에 저장하세요.",
		],
	},
	managesDomains: true,
	testRecipients: [
		{ email: "delivered@resend.dev", label: "전달 성공" },
		{ email: "bounced@resend.dev", label: "반송" },
		{ email: "complained@resend.dev", label: "스팸 신고" },
	],
	testSender: {
		email: "onboarding@resend.dev",
		note: "도메인 인증 전에는 이 주소로 Resend 가입 이메일에만 보낼 수 있습니다.",
	},

	async send(message, creds, ctx) {
		const reply = await call(ctx, `${API}/emails`, {
			method: "POST",
			headers: { ...auth(creds), "idempotency-key": message.idempotencyKey },
			body: JSON.stringify(toPayload(message)),
		});
		if (reply.status === 200 && reply.json?.id) return { providerMessageId: text(reply.json.id) };
		throw toError(reply);
	},

	async sendBatch(messages, idempotencyKey, creds, ctx) {
		const reply = await call(ctx, `${API}/emails/batch`, {
			method: "POST",
			headers: { ...auth(creds), "idempotency-key": idempotencyKey },
			body: JSON.stringify(messages.map(toPayload)),
		});
		if (reply.status !== 200) throw toError(reply);
		const ids: { id?: string }[] = reply.json?.data ?? [];
		// Results are matched by position, so a short list can't be trusted for any of them.
		if (ids.length !== messages.length || ids.some((item) => !item?.id)) {
			throw new SendError(
				"unknown",
				`배치 ${messages.length}건 중 ${ids.length}건의 결과만 받았습니다`,
				{
					code: "incomplete_batch",
					final: true,
				},
			);
		}
		return ids.map((item) => ({ providerMessageId: text(item.id) }));
	},

	async verify(creds, ctx) {
		const reply = await call(ctx, `${API}/domains?limit=100`, { headers: auth(creds) });
		if (reply.status === 200) {
			// Only free plans carry a daily quota header.
			const free = reply.headers.has("x-resend-daily-quota");
			const domains = (reply.json?.data ?? []).map((d: { name: string; status: string }) => ({
				name: d.name,
				verified: d.status === "verified",
			}));
			return {
				ok: true,
				message: domains.length
					? `도메인 ${domains.length}개를 확인했습니다`
					: "키가 유효합니다. 등록된 도메인이 없습니다",
				domains,
				suggestedDailyLimit: free ? 100 : undefined,
				details: free ? [{ label: "요금제", value: "무료 (하루 100통)" }] : undefined,
			};
		}
		// A sending-only key is valid but may not list domains.
		if (
			text(reply.json?.name) === "restricted_api_key" &&
			!/not active/i.test(text(reply.json?.message))
		) {
			return { ok: true, message: "발송 전용 키입니다. 도메인 목록은 확인할 수 없습니다" };
		}
		return { ok: false, message: text(reply.json?.message) || `HTTP ${reply.status}` };
	},

	async installWebhook(endpoint, creds, ctx) {
		const reply = await manage(ctx, creds, "POST", "/webhooks", { endpoint, events: HOOK_EVENTS });
		const secret = text(reply.json?.signing_secret);
		if (!secret) throw new SendError("message", "Resend가 서명 키를 돌려주지 않았습니다");
		return { webhook_secret: secret };
	},

	domains: {
		async list(creds, ctx) {
			const reply = await manage(ctx, creds, "GET", "/domains?limit=100");
			const domains: ResendDomain[] = reply.json?.data ?? [];
			// The list omits DNS records; they only matter while a domain is still being set up.
			return Promise.all(
				domains.map(async (domain) =>
					domain.status === "verified"
						? toDomain(domain)
						: toDomain(
								(await manage(ctx, creds, "GET", `/domains/${encodeURIComponent(domain.id)}`)).json,
							),
				),
			);
		},
		async create(name, creds, ctx) {
			return toDomain((await manage(ctx, creds, "POST", "/domains", { name })).json);
		},
		async verify(id, creds, ctx) {
			await manage(ctx, creds, "POST", `/domains/${encodeURIComponent(id)}/verify`);
		},
	},

	async parseWebhook(request, creds, ctx) {
		const secret = text(creds.webhook_secret);
		if (!secret) throw new HookRejected("Signing secret이 등록되지 않았습니다");
		const id = request.headers.get("svix-id") ?? "";
		const timestamp = request.headers.get("svix-timestamp") ?? "";
		const signatures = request.headers.get("svix-signature") ?? "";
		const expected = createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64"))
			.update(`${id}.${timestamp}.${request.body}`)
			.digest("base64");
		const valid = signatures.split(" ").some((entry) => {
			const [version, value] = entry.split(",", 2);
			return version === "v1" && !!value && safeEqual(value, expected);
		});
		if (!valid) throw new HookRejected("서명이 일치하지 않습니다");
		assertFresh(Number(timestamp), ctx.now());

		// biome-ignore lint/suspicious/noExplicitAny: shape is checked field by field below
		const body = parseHookJson(request.body) as any;
		let type = EVENTS[body?.type];
		if (!type) return { events: [] };
		const data = body.data ?? {};
		const bounce = data.bounce;
		if (type === "bounced" && bounce?.type && !/permanent/i.test(bounce.type))
			type = "soft_bounced";
		return {
			events: [
				{
					type,
					dedupeId: id,
					at: Date.parse(body.created_at) || ctx.now(),
					mailoId: text(data.tags?.mailo_id) || undefined,
					providerMessageId: text(data.email_id) || undefined,
					rfcMessageId: data.message_id ? stripAngles(data.message_id) : undefined,
					recipient: data.to?.[0],
					detail: text(bounce?.message || data.failed?.reason || data.click?.link) || undefined,
				},
			],
		};
	},
};
