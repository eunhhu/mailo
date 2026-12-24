import { createHash, createHmac, createVerify } from "node:crypto";
import { formatAddress, stripAngles } from "../lib/email";
import { type HttpReply, call, omitHeaders, parseHookJson, text } from "./http";
import {
	type AdapterContext,
	type Credentials,
	type EventType,
	HookRejected,
	type ProviderAdapter,
	SendError,
} from "./types";

const REGIONS = [
	["ap-northeast-2", "서울"],
	["ap-northeast-1", "도쿄"],
	["ap-northeast-3", "오사카"],
	["ap-southeast-1", "싱가포르"],
	["ap-southeast-2", "시드니"],
	["ap-south-1", "뭄바이"],
	["us-east-1", "버지니아"],
	["us-east-2", "오하이오"],
	["us-west-1", "캘리포니아"],
	["us-west-2", "오리건"],
	["eu-west-1", "아일랜드"],
	["eu-west-2", "런던"],
	["eu-west-3", "파리"],
	["eu-central-1", "프랑크푸르트"],
	["eu-north-1", "스톡홀름"],
	["eu-south-1", "밀라노"],
	["ca-central-1", "캐나다"],
	["sa-east-1", "상파울루"],
];

const DISALLOWED = [
	"bcc",
	"cc",
	"content-disposition",
	"content-type",
	"date",
	"from",
	"message-id",
	"mime-version",
	"reply-to",
	"return-path",
	"subject",
	"to",
];

const EVENTS: Record<string, EventType> = {
	Send: "accepted",
	Delivery: "delivered",
	DeliveryDelay: "deferred",
	Bounce: "bounced",
	Complaint: "complained",
	Reject: "failed",
	"Rendering Failure": "failed",
	Open: "opened",
	Click: "clicked",
	Subscription: "unsubscribed",
};

const hex = (data: string) => createHash("sha256").update(data, "utf8").digest("hex");
const hmac = (key: string | Buffer, data: string) =>
	createHmac("sha256", key).update(data, "utf8").digest();

/** AWS Signature Version 4 for a JSON request without a query string. */
export function signV4(input: {
	method: string;
	host: string;
	path: string;
	body: string;
	region: string;
	service: string;
	accessKeyId: string;
	secretAccessKey: string;
	sessionToken?: string;
	now: number;
}): Record<string, string> {
	const amzDate = new Date(input.now).toISOString().replace(/[-:]|\.\d{3}/g, "");
	const day = amzDate.slice(0, 8);
	const headers: Record<string, string> = {
		"content-type": "application/json",
		host: input.host,
		"x-amz-content-sha256": hex(input.body),
		"x-amz-date": amzDate,
	};
	if (input.sessionToken) headers["x-amz-security-token"] = input.sessionToken;
	const names = Object.keys(headers).sort();
	const signed = names.join(";");
	const canonical = [
		input.method,
		input.path,
		"",
		...names.map((name) => `${name}:${headers[name]}`),
		"",
		signed,
		headers["x-amz-content-sha256"],
	].join("\n");
	const scope = `${day}/${input.region}/${input.service}/aws4_request`;
	const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, hex(canonical)].join("\n");
	const key = [input.region, input.service, "aws4_request"].reduce<Buffer>(
		(acc, part) => hmac(acc, part),
		hmac(`AWS4${input.secretAccessKey}`, day),
	);
	const signature = createHmac("sha256", key).update(toSign).digest("hex");
	const { host: _host, ...rest } = headers;
	return {
		...rest,
		authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
	};
}

function request(
	ctx: AdapterContext,
	creds: Credentials,
	method: string,
	path: string,
	payload?: unknown,
): Promise<HttpReply> {
	const region = text(creds.region);
	const host = `email.${region}.amazonaws.com`;
	const body = payload ? JSON.stringify(payload) : "";
	const headers = signV4({
		method,
		host,
		path,
		body,
		region,
		service: "ses",
		accessKeyId: text(creds.access_key_id),
		secretAccessKey: text(creds.secret_access_key),
		now: ctx.now(),
	});
	return call(ctx, `https://${host}${path}`, { method, headers, body: body || undefined });
}

function toError(reply: HttpReply): SendError {
	const name =
		(reply.headers.get("x-amzn-errortype") || text(reply.json?.__type))
			.split(":")[0]
			.split("#")
			.pop() ?? "";
	const detail = text(reply.json?.message ?? reply.json?.Message) || name || `HTTP ${reply.status}`;
	const options = { code: name || reply.status };
	if (/daily message quota/i.test(detail)) return new SendError("quota", detail, options);
	if (/TooManyRequests|Throttling/.test(name) || /sending rate exceeded/i.test(detail)) {
		return new SendError("rate_limited", detail, { ...options, retryAfterMs: 1000 });
	}
	if (/LimitExceeded/.test(name)) return new SendError("quota", detail, options);
	if (/MailFromDomainNotVerified/.test(name) || /not verified/i.test(detail))
		return new SendError("sender", detail, options);
	if (/AccountSuspended|SendingPaused/.test(name) || reply.status === 401 || reply.status === 403) {
		return new SendError("auth", detail, options);
	}
	if (reply.status === 502 || reply.status === 504)
		return new SendError("unknown", detail, options);
	if (reply.status >= 500 || reply.status === 408)
		return new SendError("transient", detail, options);
	return new SendError("message", detail, options);
}

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

function snsUrl(value: unknown): URL {
	let url: URL;
	try {
		url = new URL(text(value));
	} catch {
		throw new HookRejected("SNS 주소가 올바르지 않습니다");
	}
	if (url.protocol !== "https:" || url.port || !SNS_HOST.test(url.hostname)) {
		throw new HookRejected("AWS SNS가 아닌 주소입니다");
	}
	return url;
}

const certificates = new Map<string, string>();

async function verifySns(body: Record<string, string>, ctx: AdapterContext): Promise<void> {
	const url = snsUrl(body.SigningCertURL);
	if (!url.pathname.endsWith(".pem")) throw new HookRejected("인증서 주소가 올바르지 않습니다");
	let pem = certificates.get(url.href);
	if (!pem) {
		const reply = await call(ctx, url.href, { method: "GET" });
		if (reply.status !== 200) throw new HookRejected("SNS 인증서를 가져오지 못했습니다");
		pem = reply.text;
		certificates.set(url.href, pem);
	}
	const keys =
		body.Type === "Notification"
			? ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
			: ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
	const toSign = keys
		.filter((key) => body[key] !== undefined && body[key] !== null)
		.map((key) => `${key}\n${body[key]}\n`)
		.join("");
	const algorithm = body.SignatureVersion === "2" ? "RSA-SHA256" : "RSA-SHA1";
	let valid = false;
	try {
		valid = createVerify(algorithm)
			.update(toSign, "utf8")
			.verify(pem, text(body.Signature), "base64");
	} catch {
		valid = false;
	}
	if (!valid) throw new HookRejected("SNS 서명이 일치하지 않습니다");
}

export const ses: ProviderAdapter = {
	id: "ses",
	label: "Amazon SES",
	tagline: "대량 발송 단가가 낮습니다. 서울 리전을 쓸 수 있습니다.",
	docsUrl: "https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html",
	keyUrl: "https://console.aws.amazon.com/iam/home#/users",
	fields: [
		{
			key: "region",
			label: "리전",
			type: "select",
			required: true,
			default: "ap-northeast-2",
			options: REGIONS.map(([value, label]) => ({ value, label: `${label} (${value})` })),
		},
		{
			key: "access_key_id",
			label: "Access key ID",
			type: "text",
			required: true,
			placeholder: "AKIA…",
		},
		{
			key: "secret_access_key",
			label: "Secret access key",
			type: "secret",
			required: true,
			help: "ses:SendEmail과 ses:GetAccount 권한만 준 IAM 사용자를 권장합니다.",
		},
		{
			key: "configuration_set",
			label: "Configuration set",
			type: "text",
			help: "반송·불만 이벤트를 SNS로 받으려면 필요합니다.",
		},
	],
	policy: {
		cold: "prohibited",
		note: "AWS 약관이 원치 않는 대량 메일을 금지합니다. 반송률 2%, 불만율 0.1% 미만이 권장되며 넘으면 발송이 중지될 수 있습니다.",
		url: "https://aws.amazon.com/aup/",
	},
	defaults: { ratePerSec: 1, dailyLimit: 200 },
	batchSize: 1,
	idempotent: false,
	webhook: {
		mode: "signed",
		events: ["전달", "반송", "불만 신고", "지연"],
		steps: [
			"SES의 Configuration set에 Event destination을 추가하고 대상으로 SNS 주제를 고르세요.",
			"Deliveries, Hard bounces, Complaints, Rejects, Delivery delays를 선택하세요.",
			"그 SNS 주제에 HTTPS 구독을 만들고 아래 주소를 넣으세요. 구독 확인은 Mailo가 자동으로 처리합니다.",
			"SNS가 보내는 요청은 AWS 인증서로 서명을 확인하므로 따로 저장할 키가 없습니다.",
		],
	},

	async send(message, creds, ctx) {
		const utf8 = (Data: string) => ({ Data, Charset: "UTF-8" });
		const reply = await request(ctx, creds, "POST", "/v2/email/outbound-emails", {
			FromEmailAddress: formatAddress(message.from, true),
			Destination: { ToAddresses: [formatAddress(message.to, true)] },
			ReplyToAddresses: message.replyTo ? [message.replyTo] : undefined,
			ConfigurationSetName: creds.configuration_set || undefined,
			EmailTags: [
				{ Name: "mailo_id", Value: message.id },
				{ Name: "stream", Value: message.stream },
			],
			Content: {
				Simple: {
					Subject: utf8(message.subject),
					Body: { Text: utf8(message.text), Html: message.html ? utf8(message.html) : undefined },
					Headers: Object.entries(omitHeaders(message.headers, DISALLOWED)).map(
						([Name, Value]) => ({ Name, Value }),
					),
					Attachments: message.attachments.length
						? message.attachments.map((a) => ({
								FileName: a.filename,
								ContentType: a.contentType,
								RawContent: a.content,
								ContentTransferEncoding: "BASE64",
							}))
						: undefined,
				},
			},
		});
		if (reply.status === 200 && reply.json?.MessageId)
			return { providerMessageId: text(reply.json.MessageId) };
		throw toError(reply);
	},

	async verify(creds, ctx) {
		const reply = await request(ctx, creds, "GET", "/v2/email/account");
		if (reply.status !== 200) return { ok: false, message: toError(reply).message };
		const quota = reply.json?.SendQuota ?? {};
		const production = Boolean(reply.json?.ProductionAccessEnabled);
		const enabled = reply.json?.SendingEnabled !== false;
		return {
			ok: enabled,
			message: !enabled
				? "이 계정의 발송이 중지된 상태입니다"
				: production
					? "프로덕션 계정을 확인했습니다"
					: "SES 샌드박스 계정입니다. 인증한 주소로만 보낼 수 있습니다",
			details: [
				{
					label: "24시간 한도",
					value: `${Number(quota.Max24HourSend ?? 0).toLocaleString("ko-KR")}통`,
				},
				{ label: "초당 한도", value: `${quota.MaxSendRate ?? 0}통` },
				{
					label: "최근 24시간",
					value: `${Number(quota.SentLast24Hours ?? 0).toLocaleString("ko-KR")}통`,
				},
			],
			suggestedRate: Number(quota.MaxSendRate) || undefined,
			suggestedDailyLimit:
				Number(quota.Max24HourSend) > 0 ? Number(quota.Max24HourSend) : undefined,
		};
	},

	async parseWebhook(hook, _creds, ctx) {
		const body = parseHookJson(hook.body) as Record<string, string>;
		await verifySns(body, ctx);
		if (body.Type === "SubscriptionConfirmation") {
			return { events: [], confirmUrl: snsUrl(body.SubscribeURL).href };
		}
		if (body.Type !== "Notification") return { events: [] };
		// SNS wraps the SES event as a string; topics also carry a plain-text test message.
		let event: Record<string, unknown>;
		try {
			event = JSON.parse(body.Message);
		} catch {
			return { events: [] };
		}
		// biome-ignore lint/suspicious/noExplicitAny: shape is checked field by field below
		const e = event as any;
		let type = EVENTS[e.eventType ?? e.notificationType];
		if (!type) return { events: [] };
		if (type === "bounced" && e.bounce?.bounceType !== "Permanent") type = "soft_bounced";
		const recipient = e.bounce?.bouncedRecipients?.[0] ??
			e.complaint?.complainedRecipients?.[0] ?? { emailAddress: e.mail?.destination?.[0] };
		return {
			events: [
				{
					type,
					dedupeId: body.MessageId,
					at:
						Date.parse(
							e.bounce?.timestamp ??
								e.complaint?.timestamp ??
								e.delivery?.timestamp ??
								body.Timestamp,
						) || ctx.now(),
					mailoId: e.mail?.tags?.mailo_id?.[0],
					providerMessageId: e.mail?.messageId,
					rfcMessageId: e.mail?.commonHeaders?.messageId
						? stripAngles(e.mail.commonHeaders.messageId)
						: undefined,
					recipient: recipient?.emailAddress,
					detail:
						text(
							recipient?.diagnosticCode ||
								e.bounce?.bounceSubType ||
								e.delivery?.smtpResponse ||
								e.reject?.reason ||
								e.click?.link,
						) || undefined,
					bot: Boolean(e.open?.isBotEvent ?? e.click?.isBotEvent),
				},
			],
		};
	},
};
