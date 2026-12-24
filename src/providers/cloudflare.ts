import { safeEqual } from "../lib/crypto";
import { stripAngles } from "../lib/email";
import { call, parseHookJson, statusError, text } from "./http";
import {
	type EventType,
	HookRejected,
	type ProviderAdapter,
	type ProviderEvent,
	SendError,
} from "./types";

const API = "https://api.cloudflare.com/client/v4";

/** The API rejects the whole request when it sees a header outside its allowlist. */
const ALLOWED = new Set([
	"in-reply-to",
	"references",
	"list-unsubscribe",
	"list-unsubscribe-post",
	"list-id",
	"list-help",
	"precedence",
	"auto-submitted",
	"importance",
	"priority",
	"organization",
]);

const EVENTS: Record<string, EventType> = {
	"cf.email.sending.message.delivered": "delivered",
	"cf.email.sending.message.deferred": "deferred",
	"cf.email.sending.message.bounced": "bounced",
	"cf.email.sending.message.failed": "failed",
	"cf.email.sending.message.rejected": "failed",
	"cf.email.sending.message.complained": "complained",
};

const SNIPPET = `// Queue consumer: Email Sending 이벤트를 Mailo로 전달합니다.
export default {
  async queue(batch, env) {
    const res = await fetch(env.MAILO_HOOK_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: \`Bearer \${env.MAILO_HOOK_TOKEN}\`,
      },
      body: JSON.stringify(batch.messages.map((m) => m.body)),
    });
    if (!res.ok) throw new Error(\`Mailo \${res.status}\`);
  },
};`;

export const cloudflare: ProviderAdapter = {
	id: "cloudflare",
	label: "Cloudflare Email",
	tagline: "이미 Cloudflare를 쓰는 도메인의 트랜잭션 메일에 맞습니다.",
	docsUrl: "https://developers.cloudflare.com/email-service/api/send-emails/rest-api/",
	keyUrl: "https://dash.cloudflare.com/profile/api-tokens",
	fields: [
		{
			key: "account_id",
			label: "Account ID",
			type: "text",
			required: true,
			placeholder: "32자리 16진수",
			help: "대시보드 주소의 dash.cloudflare.com/ 바로 뒤에 있는 값입니다.",
		},
		{
			key: "api_token",
			label: "API 토큰",
			type: "secret",
			required: true,
			help: "Email Sending Write 권한이 있는 토큰이 필요합니다.",
		},
	],
	policy: {
		cold: "prohibited",
		transactionalOnly: true,
		note: "서비스 약관이 용도를 트랜잭션 메일로 한정하고 원치 않는 메일을 금지합니다.",
		url: "https://www.cloudflare.com/service-specific-terms-developer-platform/",
	},
	defaults: { ratePerSec: 5, dailyLimit: null },
	batchSize: 1,
	idempotent: false,
	webhook: {
		mode: "bearer",
		events: ["전달", "반송", "불만 신고", "지연"],
		steps: [
			"Cloudflare는 이벤트를 웹훅이 아니라 Queues로 보냅니다. 발송 도메인에 Queue 이벤트 구독을 만드세요.",
			"아래 Worker를 그 Queue의 consumer로 배포하세요.",
			"MAILO_HOOK_URL과 MAILO_HOOK_TOKEN에 아래 주소와 토큰을 넣으세요.",
		],
		snippet: SNIPPET,
	},

	async send(message, creds, ctx) {
		const headers: Record<string, string> = { "X-Mailo-Id": message.id };
		for (const [name, value] of Object.entries(message.headers)) {
			if (ALLOWED.has(name.toLowerCase()) || /^x-/i.test(name)) headers[name] = value;
		}
		const reply = await call(
			ctx,
			`${API}/accounts/${encodeURIComponent(text(creds.account_id))}/email/sending/send`,
			{
				method: "POST",
				headers: { authorization: `Bearer ${creds.api_token}`, "content-type": "application/json" },
				body: JSON.stringify({
					from: { address: message.from.email, name: message.from.name ?? null },
					to: message.to.email,
					reply_to: message.replyTo || undefined,
					subject: message.subject,
					html: message.html ?? undefined,
					text: message.text,
					headers,
					attachments: message.attachments.length
						? message.attachments.map((a) => ({
								content: a.content,
								filename: a.filename,
								type: a.contentType,
								disposition: "attachment",
							}))
						: undefined,
				}),
			},
		);
		const result = reply.json?.result;
		if (reply.status === 200 && reply.json?.success) {
			if (result?.permanent_bounces?.length) {
				throw new SendError("recipient", "수신 서버가 영구 반송했습니다", {
					code: "permanent_bounce",
					hardBounce: true,
				});
			}
			if (result?.suppressed_recipients?.length) {
				throw new SendError("recipient", "Cloudflare 수신거부 목록에 있는 주소입니다", {
					code: "suppressed",
				});
			}
			const id = stripAngles(text(result?.message_id));
			return { providerMessageId: id || message.id, rfcMessageId: id || undefined };
		}
		const error = reply.json?.errors?.[0];
		const code = Number(error?.code);
		const detail = text(error?.message);
		if (code === 10205) throw new SendError("recipient", detail, { code });
		if (code === 10204 || code === 10208) throw new SendError("sender", detail, { code });
		if (code === 10203 || code === 10207 || code === 10105)
			throw new SendError("auth", detail, { code });
		// 10206 is documented as "No email was sent. Retry later."
		if (code === 10206) throw new SendError("transient", detail, { code });
		throw statusError(reply, detail, code || undefined);
	},

	async verify(creds, ctx) {
		const reply = await call(ctx, `${API}/user/tokens/verify`, {
			headers: { authorization: `Bearer ${creds.api_token}` },
		});
		if (reply.status === 200 && reply.json?.result?.status === "active") {
			return {
				ok: true,
				message: "토큰이 활성 상태입니다. 발송 권한과 Account ID는 테스트 메일로 확인하세요",
			};
		}
		return {
			ok: false,
			message: text(reply.json?.errors?.[0]?.message) || "토큰을 확인하지 못했습니다",
		};
	},

	async parseWebhook(request, _creds, ctx) {
		const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
		if (!safeEqual(token, request.hookToken))
			throw new HookRejected("Bearer 토큰이 일치하지 않습니다");
		const parsed = parseHookJson(request.body);
		const events: ProviderEvent[] = [];
		// biome-ignore lint/suspicious/noExplicitAny: shape is checked field by field below
		for (const item of (Array.isArray(parsed) ? parsed : [parsed]) as any[]) {
			const type = EVENTS[item?.type];
			if (!type) continue;
			const payload = item.payload ?? {};
			const id = stripAngles(text(payload.messageId));
			events.push({
				type,
				dedupeId: text(payload.eventId) || `${item.type}:${id}:${payload.recipient}`,
				at: Date.parse(item.metadata?.eventTimestamp) || ctx.now(),
				providerMessageId: id || undefined,
				recipient: payload.recipient,
				detail:
					text(
						payload.delivery?.smtpResponse ||
							payload.bounce?.reason ||
							payload.failure?.reason ||
							payload.rejection?.reason,
					) || undefined,
			});
		}
		return { events };
	},
};
