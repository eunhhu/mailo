import { createHmac } from "node:crypto";
import { safeEqual } from "../lib/crypto";
import { formatAddress, stripAngles } from "../lib/email";
import { assertFresh, call, parseHookJson, statusError, text } from "./http";
import {
	type Credentials,
	type EventType,
	HookRejected,
	type ProviderAdapter,
	SendError,
} from "./types";

const HOSTS: Record<string, string> = {
	us: "https://api.mailgun.net",
	eu: "https://api.eu.mailgun.net",
};

const EVENTS: Record<string, EventType> = {
	accepted: "accepted",
	delivered: "delivered",
	opened: "opened",
	clicked: "clicked",
	complained: "complained",
	unsubscribed: "unsubscribed",
};

const host = (creds: Credentials) => HOSTS[text(creds.region)] ?? HOSTS.us;
const auth = (creds: Credentials) => ({
	authorization: `Basic ${Buffer.from(`api:${creds.api_key}`).toString("base64")}`,
});

export const mailgun: ProviderAdapter = {
	id: "mailgun",
	label: "Mailgun",
	tagline: "대량 발송과 세밀한 로그에 강합니다. 미국·유럽 리전을 고를 수 있습니다.",
	docsUrl: "https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/messages",
	keyUrl: "https://app.mailgun.com/settings/api_security",
	fields: [
		{
			key: "api_key",
			label: "API 키",
			type: "secret",
			required: true,
			placeholder: "key-… 또는 도메인 Sending key",
		},
		{
			key: "domain",
			label: "발송 도메인",
			type: "text",
			required: true,
			placeholder: "mg.example.com",
		},
		{
			key: "region",
			label: "리전",
			type: "select",
			default: "us",
			options: [
				{ value: "us", label: "US" },
				{ value: "eu", label: "EU" },
			],
		},
	],
	policy: {
		cold: "consent",
		note: "구매·대여 명단을 금지하고 마케팅 메일에는 증명 가능한 사전 동의를 요구합니다. 반송 5%, 불만 0.08% 이하를 유지해야 합니다.",
		url: "https://www.mailgun.com/legal/aup/",
	},
	defaults: { ratePerSec: 10, dailyLimit: null },
	batchSize: 1,
	idempotent: false,
	webhook: {
		mode: "signed",
		field: { key: "webhook_secret", label: "HTTP webhook signing key", type: "secret" },
		events: ["전달", "반송", "불만 신고", "수신거부"],
		steps: [
			"Mailgun의 Send → Sending → Webhooks에서 발송 도메인을 고르세요.",
			"Delivered, Permanent Failure, Temporary Failure, Spam Complaints, Unsubscribes마다 아래 주소를 등록하세요.",
			"Settings → API Security의 HTTP webhook signing key를 아래 칸에 저장하세요. API 키와는 다른 값입니다.",
		],
	},

	async send(message, creds, ctx) {
		const form = new FormData();
		form.set("from", formatAddress(message.from));
		form.set("to", formatAddress(message.to));
		form.set("subject", message.subject);
		form.set("text", message.text);
		if (message.html) form.set("html", message.html);
		if (message.replyTo) form.set("h:Reply-To", message.replyTo);
		for (const [name, value] of Object.entries(message.headers)) form.set(`h:${name}`, value);
		for (const tag of [message.stream, ...message.tags].slice(0, 10)) form.append("o:tag", tag);
		form.set("o:tracking", "no");
		form.set("v:mailo_id", message.id);
		for (const a of message.attachments) {
			form.append(
				"attachment",
				new Blob([Buffer.from(a.content, "base64")], { type: a.contentType }),
				a.filename,
			);
		}
		const reply = await call(
			ctx,
			`${host(creds)}/v3/${encodeURIComponent(text(creds.domain))}/messages`,
			{
				method: "POST",
				headers: auth(creds),
				body: form,
			},
		);
		if (reply.status === 200 && reply.json?.id) {
			const id = stripAngles(text(reply.json.id));
			return { providerMessageId: id, rfcMessageId: id };
		}
		const detail = text(reply.json?.message);
		if (reply.status === 400 && /'?to'? parameter is not a valid address/i.test(detail)) {
			throw new SendError("recipient", detail, { code: 400 });
		}
		if (reply.status === 404)
			throw new SendError("auth", detail || "도메인을 찾을 수 없습니다", { code: 404 });
		throw statusError(reply, detail);
	},

	async verify(creds, ctx) {
		const name = text(creds.domain);
		const reply = await call(ctx, `${host(creds)}/v4/domains/${encodeURIComponent(name)}`, {
			headers: auth(creds),
		});
		if (reply.status === 200) {
			const state = text(reply.json?.domain?.state);
			const active = state === "active";
			return {
				ok: true,
				message: active
					? `${name} 도메인이 활성 상태입니다`
					: `키는 유효하지만 도메인 상태가 ${state || "미확인"}입니다`,
				domains: [{ name, verified: active }],
			};
		}
		if (reply.status === 404)
			return { ok: false, message: "이 리전에서 도메인을 찾을 수 없습니다. 리전을 확인하세요" };
		if (reply.status === 401 || reply.status === 403) {
			return {
				ok: false,
				message:
					"API 키가 거부되었습니다. 도메인 Sending key는 연결 테스트를 할 수 없어 계정 키가 필요합니다",
			};
		}
		return { ok: false, message: text(reply.json?.message) || `HTTP ${reply.status}` };
	},

	async parseWebhook(request, creds, ctx) {
		const secret = text(creds.webhook_secret);
		if (!secret) throw new HookRejected("Webhook signing key가 등록되지 않았습니다");
		// biome-ignore lint/suspicious/noExplicitAny: shape is checked field by field below
		const body = parseHookJson(request.body) as any;
		const { timestamp, token, signature } = body?.signature ?? {};
		const expected = createHmac("sha256", secret).update(`${timestamp}${token}`).digest("hex");
		if (!signature || !safeEqual(text(signature), expected))
			throw new HookRejected("서명이 일치하지 않습니다");
		assertFresh(Number(timestamp), ctx.now());

		// The payload reference shows the event flat; live deliveries nest it under `event-data`.
		const event = body["event-data"] ?? body;
		const failed = event.event === "failed" || event.event === "rejected";
		const type = failed
			? event.severity === "temporary"
				? "deferred"
				: "bounced"
			: EVENTS[event.event];
		if (!type) return { events: [] };
		const status = event["delivery-status"];
		const soft =
			type === "bounced" && (event.event === "rejected" || status?.["bounce-type"] === "soft");
		return {
			events: [
				{
					type: soft ? "soft_bounced" : type,
					dedupeId: text(event.id) || `${token}`,
					at: Math.round(Number(event.timestamp) * 1000) || ctx.now(),
					mailoId: text(event["user-variables"]?.mailo_id) || undefined,
					providerMessageId: stripAngles(text(event.message?.headers?.["message-id"])) || undefined,
					recipient: event.recipient,
					detail:
						text(status?.message || status?.description || event.reason || event.url) || undefined,
					bot: Boolean(event["client-info"]?.bot),
				},
			],
		};
	},
};
