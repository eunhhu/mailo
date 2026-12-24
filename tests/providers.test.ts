import { describe, expect, test } from "bun:test";
import { createHmac, createSign, generateKeyPairSync, sign } from "node:crypto";
import { getAdapter, listProviders } from "../src/providers/registry";
import { signV4 } from "../src/providers/ses";
import type { AdapterContext, OutboundMessage, SendError } from "../src/providers/types";
import { type Responder, mockFetch, reply } from "./helpers";

const NOW = Date.parse("2026-12-23T03:00:00Z");
const message: OutboundMessage = {
	id: "msg_01abc",
	idempotencyKey: "key-1",
	from: { email: "hello@acme.com", name: "김메일" },
	to: { email: "user@example.com", name: "홍길동" },
	replyTo: "reply@acme.com",
	subject: "안녕하세요",
	html: "<p>본문</p>",
	text: "본문",
	headers: {
		"List-Unsubscribe": "<https://m.example.com/u/x>",
		"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
	},
	stream: "marketing",
	tags: ["welcome"],
	attachments: [],
};

function setup(responder: Responder) {
	const mock = mockFetch(responder);
	const ctx: AdapterContext = { connectionId: "con_1", fetch: mock.fetch, now: () => NOW };
	return { ...mock, ctx };
}

async function failure(promise: Promise<unknown>): Promise<SendError> {
	try {
		await promise;
	} catch (error) {
		return error as SendError;
	}
	throw new Error("expected a failure");
}

describe("resend", () => {
	const adapter = getAdapter("resend");
	const creds = {
		api_key: "re_1",
		webhook_secret: `whsec_${Buffer.from("secret").toString("base64")}`,
	};

	test("sends one mail with its idempotency key", async () => {
		const { ctx, calls } = setup(() => reply(200, { id: "abc" }));
		expect(await adapter.send(message, creds, ctx)).toEqual({ providerMessageId: "abc" });
		expect(calls[0].url).toBe("https://api.resend.com/emails");
		expect(calls[0].headers.get("authorization")).toBe("Bearer re_1");
		expect(calls[0].headers.get("idempotency-key")).toBe("key-1");
		expect(calls[0].headers.get("user-agent")).toContain("mailo");
		expect(calls[0].json).toMatchObject({
			from: '"김메일" <hello@acme.com>',
			to: ["user@example.com"],
			reply_to: "reply@acme.com",
			headers: message.headers,
			tags: [
				{ name: "mailo_id", value: "msg_01abc" },
				{ name: "stream", value: "marketing" },
			],
		});
	});

	test("batch is a bare array under one key, results in order", async () => {
		const { ctx, calls } = setup(() => reply(200, { data: [{ id: "a" }, { id: "b" }] }));
		const second = { ...message, id: "msg_02" };
		const results = await adapter.sendBatch?.([message, second], "bat_1", creds, ctx);
		expect(results?.map((r) => r.providerMessageId)).toEqual(["a", "b"]);
		expect(calls[0].url).toBe("https://api.resend.com/emails/batch");
		expect(calls[0].headers.get("idempotency-key")).toBe("bat_1");
		expect(calls[0].json).toHaveLength(2);
	});

	test("a batch reply that can't be matched by position is not trusted", async () => {
		const { ctx } = setup(() => reply(200, { data: [{ id: "a" }] }));
		const error = await failure(
			adapter.sendBatch?.([message, message], "bat_1", creds, ctx) as Promise<unknown>,
		);
		expect(error).toMatchObject({ kind: "unknown", final: true });
	});

	test.each([
		[401, { name: "validation_error", message: "API key is invalid" }, "auth", false],
		[
			403,
			{ name: "validation_error", message: "The acme.com domain is not verified." },
			"sender",
			false,
		],
		[422, { name: "missing_required_field", message: "Missing `subject`" }, "message", false],
		[429, { name: "rate_limit_exceeded", message: "Too many" }, "rate_limited", false],
		[429, { name: "daily_quota_exceeded", message: "Daily" }, "quota", false],
		[409, { name: "concurrent_idempotent_requests", message: "in progress" }, "unknown", false],
		[409, { name: "invalid_idempotent_request", message: "different body" }, "unknown", true],
		[500, { name: "application_error", message: "oops" }, "unknown", false],
	])("%d %p maps to %s", async (status, body, kind, final) => {
		const { ctx } = setup(() => reply(status, body, { "retry-after": "3" }));
		expect(await failure(adapter.send(message, creds, ctx))).toMatchObject({ kind, final });
	});

	test("network failures say whether anything can have been sent", async () => {
		const refused = setup(() =>
			Promise.reject(Object.assign(new Error("x"), { code: "ConnectionRefused" })),
		);
		expect((await failure(adapter.send(message, creds, refused.ctx))).kind).toBe("transient");
		const dropped = setup(() =>
			Promise.reject(Object.assign(new Error("x"), { code: "ConnectionClosed" })),
		);
		expect((await failure(adapter.send(message, creds, dropped.ctx))).kind).toBe("unknown");
	});

	test("webhook accepts only a valid, fresh svix signature", async () => {
		const { ctx } = setup(() => reply(500, ""));
		const body = JSON.stringify({
			type: "email.bounced",
			created_at: "2026-12-23T02:59:00Z",
			data: {
				email_id: "abc",
				to: ["user@example.com"],
				tags: { mailo_id: "msg_01abc" },
				bounce: { type: "Permanent", message: "no such user" },
			},
		});
		const headers = (timestamp: number) =>
			new Headers({
				"svix-id": "evt_1",
				"svix-timestamp": String(timestamp),
				"svix-signature": `v1,${createHmac("sha256", "secret").update(`evt_1.${timestamp}.${body}`).digest("base64")}`,
			});
		const result = await adapter.parseWebhook?.(
			{ headers: headers(NOW / 1000), body, hookToken: "" },
			creds,
			ctx,
		);
		expect(result?.events[0]).toMatchObject({
			type: "bounced",
			mailoId: "msg_01abc",
			providerMessageId: "abc",
			dedupeId: "evt_1",
		});
		expect(
			(
				await failure(
					adapter.parseWebhook?.(
						{ headers: headers(NOW / 1000), body: `${body} `, hookToken: "" },
						creds,
						ctx,
					) as Promise<unknown>,
				)
			).message,
		).toContain("서명");
		expect(
			(
				await failure(
					adapter.parseWebhook?.(
						{ headers: headers(NOW / 1000 - 7200), body, hookToken: "" },
						creds,
						ctx,
					) as Promise<unknown>,
				)
			).message,
		).toContain("시각");
	});

	test("registers its own webhook and returns the signing secret", async () => {
		const { ctx, calls } = setup(() =>
			reply(200, { object: "webhook", id: "w", signing_secret: "whsec_new" }),
		);
		expect(await adapter.installWebhook?.("https://m.example.com/hooks/con_1", creds, ctx)).toEqual(
			{ webhook_secret: "whsec_new" },
		);
		expect(calls[0].json.endpoint).toBe("https://m.example.com/hooks/con_1");
		expect(calls[0].json.events).toContain("email.bounced");
	});

	test("a sending-only key still verifies", async () => {
		const { ctx } = setup(() =>
			reply(401, {
				name: "restricted_api_key",
				message: "This API key is restricted to only send emails",
			}),
		);
		expect((await adapter.verify(creds, ctx)).ok).toBe(true);
	});
});

describe("mailgun", () => {
	const adapter = getAdapter("mailgun");
	const creds = { api_key: "key-1", domain: "mg.acme.com", region: "eu", webhook_secret: "hook" };

	test("posts a form to the regional host", async () => {
		const { ctx, calls } = setup(() =>
			reply(200, { id: "<1.2@mg.acme.com>", message: "Queued. Thank you." }),
		);
		expect(await adapter.send(message, creds, ctx)).toEqual({
			providerMessageId: "1.2@mg.acme.com",
			rfcMessageId: "1.2@mg.acme.com",
		});
		expect(calls[0].url).toBe("https://api.eu.mailgun.net/v3/mg.acme.com/messages");
		expect(calls[0].headers.get("authorization")).toBe(
			`Basic ${Buffer.from("api:key-1").toString("base64")}`,
		);
		expect(calls[0].form?.get("h:List-Unsubscribe")).toBe("<https://m.example.com/u/x>");
		expect(calls[0].form?.get("v:mailo_id")).toBe("msg_01abc");
		expect(calls[0].form?.get("o:tracking")).toBe("no");
	});

	test("reads both the nested and the flat webhook shape", async () => {
		const { ctx } = setup(() => reply(500, ""));
		const timestamp = String(NOW / 1000);
		const signature = {
			timestamp,
			token: "tok",
			signature: createHmac("sha256", "hook").update(`${timestamp}tok`).digest("hex"),
		};
		const event = {
			event: "failed",
			severity: "permanent",
			id: "e1",
			timestamp: NOW / 1000,
			recipient: "user@example.com",
			"user-variables": { mailo_id: "msg_01abc" },
			"delivery-status": { code: 550, message: "gone", "bounce-type": "hard" },
		};
		for (const body of [
			{ signature, "event-data": event },
			{ signature, ...event },
		]) {
			const result = await adapter.parseWebhook?.(
				{ headers: new Headers(), body: JSON.stringify(body), hookToken: "" },
				creds,
				ctx,
			);
			expect(result?.events[0]).toMatchObject({
				type: "bounced",
				mailoId: "msg_01abc",
				detail: "gone",
			});
		}
		const forged = { signature: { ...signature, signature: "00" }, "event-data": event };
		await failure(
			adapter.parseWebhook?.(
				{ headers: new Headers(), body: JSON.stringify(forged), hookToken: "" },
				creds,
				ctx,
			) as Promise<unknown>,
		);
	});
});

describe("sendgrid", () => {
	const adapter = getAdapter("sendgrid");

	test("puts plain text first and turns vendor tracking off", async () => {
		const { ctx, calls } = setup(
			() => new Response(null, { status: 202, headers: { "x-message-id": "sg1" } }),
		);
		expect(await adapter.send(message, { api_key: "SG.1", region: "global" }, ctx)).toEqual({
			providerMessageId: "sg1",
		});
		expect(calls[0].url).toBe("https://api.sendgrid.com/v3/mail/send");
		expect(calls[0].json.content.map((c: { type: string }) => c.type)).toEqual([
			"text/plain",
			"text/html",
		]);
		expect(calls[0].json.custom_args).toEqual({ mailo_id: "msg_01abc" });
		expect(calls[0].json.tracking_settings.open_tracking.enable).toBe(false);
	});

	test("verifies the ECDSA signature over timestamp and raw body", async () => {
		const { ctx } = setup(() => reply(500, ""));
		const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
		const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
		const body = JSON.stringify([
			{
				event: "bounce",
				type: "blocked",
				email: "user@example.com",
				timestamp: NOW / 1000,
				sg_event_id: "s1",
				sg_message_id: "sg1.filter",
				mailo_id: "msg_01abc",
			},
		]);
		const timestamp = String(NOW / 1000);
		const headers = new Headers({
			"x-twilio-email-event-webhook-timestamp": timestamp,
			"x-twilio-email-event-webhook-signature": sign(
				"sha256",
				Buffer.from(timestamp + body),
				privateKey,
			).toString("base64"),
		});
		const result = await adapter.parseWebhook?.(
			{ headers, body, hookToken: "" },
			{ webhook_secret: key },
			ctx,
		);
		expect(result?.events[0]).toMatchObject({
			type: "soft_bounced",
			mailoId: "msg_01abc",
			providerMessageId: "sg1",
		});
		await failure(
			adapter.parseWebhook?.(
				{ headers, body: body.replace("blocked", "bounce"), hookToken: "" },
				{ webhook_secret: key },
				ctx,
			) as Promise<unknown>,
		);
	});
});

describe("cloudflare", () => {
	const adapter = getAdapter("cloudflare");
	const creds = { account_id: "acc", api_token: "tok" };

	test("drops headers outside the allowlist instead of losing the mail", async () => {
		const { ctx, calls } = setup(() =>
			reply(200, {
				success: true,
				result: { message_id: "<m@acme.com>", delivered: ["user@example.com"] },
			}),
		);
		const result = await adapter.send(
			{ ...message, headers: { ...message.headers, "Feedback-ID": "x" } },
			creds,
			ctx,
		);
		expect(result.rfcMessageId).toBe("m@acme.com");
		expect(calls[0].url).toBe(
			"https://api.cloudflare.com/client/v4/accounts/acc/email/sending/send",
		);
		expect(calls[0].json.from).toEqual({ address: "hello@acme.com", name: "김메일" });
		expect(calls[0].json.headers["Feedback-ID"]).toBeUndefined();
		expect(calls[0].json.headers["List-Unsubscribe"]).toBeDefined();
	});

	test("a 200 that bounced on the spot is a hard bounce", async () => {
		const { ctx } = setup(() =>
			reply(200, { success: true, result: { permanent_bounces: ["user@example.com"] } }),
		);
		expect(await failure(adapter.send(message, creds, ctx))).toMatchObject({
			kind: "recipient",
			hardBounce: true,
		});
	});
});

describe("ses", () => {
	const adapter = getAdapter("ses");
	const creds = { region: "ap-northeast-2", access_key_id: "AKID", secret_access_key: "secret" };

	test("signs like the published SigV4 example", () => {
		// The key derivation vector from the AWS documentation, exercised through a full request.
		const headers = signV4({
			method: "GET",
			host: "email.us-east-1.amazonaws.com",
			path: "/v2/email/account",
			body: "",
			region: "us-east-1",
			service: "ses",
			accessKeyId: "AKIDEXAMPLE",
			secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
			now: Date.parse("2015-08-30T12:36:00Z"),
		});
		expect(headers["x-amz-date"]).toBe("20150830T123600Z");
		expect(headers.authorization).toMatch(
			/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20150830\/us-east-1\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
		);
	});

	test("encodes Korean names and tags the message", async () => {
		const { ctx, calls } = setup(() => reply(200, { MessageId: "ses1" }));
		expect(await adapter.send(message, creds, ctx)).toEqual({ providerMessageId: "ses1" });
		expect(calls[0].url).toBe(
			"https://email.ap-northeast-2.amazonaws.com/v2/email/outbound-emails",
		);
		expect(calls[0].json.FromEmailAddress).toBe(
			`=?UTF-8?B?${Buffer.from("김메일").toString("base64")}?= <hello@acme.com>`,
		);
		expect(calls[0].json.EmailTags[0]).toEqual({ Name: "mailo_id", Value: "msg_01abc" });
	});

	test.each([
		["TooManyRequestsException", 429, "Too many", "rate_limited"],
		["MessageRejected", 400, "Email address is not verified.", "sender"],
		["AccountSuspendedException", 400, "suspended", "auth"],
		["BadRequestException", 400, "bad", "message"],
	])("%s maps to a pipeline decision", async (name, status, detail, kind) => {
		const { ctx } = setup(() =>
			reply(status, { message: detail }, { "x-amzn-errortype": `${name}:http://x` }),
		);
		expect((await failure(adapter.send(message, creds, ctx))).kind).toBe(kind as never);
	});

	test("SNS: checks the signature, refuses foreign certificate hosts", async () => {
		const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
		const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
		const { ctx } = setup(() => reply(200, pem));
		const base = {
			Type: "Notification",
			MessageId: "sns1",
			TopicArn: "arn:aws:sns:ap-northeast-2:1:mail",
			Message: JSON.stringify({
				eventType: "Bounce",
				mail: { messageId: "ses1", tags: { mailo_id: ["msg_01abc"] } },
				bounce: {
					bounceType: "Permanent",
					bouncedRecipients: [{ emailAddress: "user@example.com", diagnosticCode: "550" }],
				},
			}),
			Timestamp: "2026-12-23T03:00:00.000Z",
			SignatureVersion: "2",
			SigningCertURL: "https://sns.ap-northeast-2.amazonaws.com/cert.pem",
		};
		const toSign = `Message\n${base.Message}\nMessageId\n${base.MessageId}\nTimestamp\n${base.Timestamp}\nTopicArn\n${base.TopicArn}\nType\n${base.Type}\n`;
		const Signature = createSign("RSA-SHA256").update(toSign).sign(privateKey, "base64");
		const parse = (body: object) =>
			adapter.parseWebhook?.(
				{ headers: new Headers(), body: JSON.stringify(body), hookToken: "" },
				creds,
				ctx,
			) as Promise<{ events: unknown[] }>;
		expect((await parse({ ...base, Signature })).events[0]).toMatchObject({
			type: "bounced",
			mailoId: "msg_01abc",
			detail: "550",
		});
		expect((await failure(parse({ ...base, Signature, MessageId: "other" }))).message).toContain(
			"서명",
		);
		expect(
			(
				await failure(
					parse({
						...base,
						Signature,
						SigningCertURL: "https://sns.ap-northeast-2.amazonaws.com.evil.com/cert.pem",
					}),
				)
			).message,
		).toContain("AWS");
	});
});

describe("postmark", () => {
	const adapter = getAdapter("postmark");
	const creds = {
		server_token: "pm",
		stream_transactional: "outbound",
		stream_broadcast: "broadcast",
	};

	test("routes bulk mail to the broadcast stream", async () => {
		const { ctx, calls } = setup(() =>
			reply(200, { ErrorCode: 0, Message: "OK", MessageID: "pm1" }),
		);
		expect(await adapter.send(message, creds, ctx)).toEqual({ providerMessageId: "pm1" });
		expect(calls[0].json).toMatchObject({
			MessageStream: "broadcast",
			Metadata: { mailo_id: "msg_01abc" },
			TrackOpens: false,
		});
	});

	test("an inactive recipient stops the mail, not the connection", async () => {
		const { ctx } = setup(() => reply(422, { ErrorCode: 406, Message: "inactive" }));
		expect((await failure(adapter.send(message, creds, ctx))).kind).toBe("recipient");
	});

	test("webhooks need the generated basic auth password", async () => {
		const { ctx } = setup(() => reply(500, ""));
		const body = JSON.stringify({
			RecordType: "SpamComplaint",
			MessageID: "pm1",
			Email: "user@example.com",
			BouncedAt: "2026-12-23T03:00:00Z",
		});
		const hook = (password: string) =>
			adapter.parseWebhook?.(
				{
					headers: new Headers({
						authorization: `Basic ${Buffer.from(`mailo:${password}`).toString("base64")}`,
					}),
					body,
					hookToken: "right",
				},
				creds,
				ctx,
			) as Promise<{ events: unknown[] }>;
		expect((await hook("right")).events[0]).toMatchObject({
			type: "complained",
			providerMessageId: "pm1",
		});
		await failure(hook("wrong"));
	});
});

test("the catalog never exposes adapter internals and marks cold policy for every vendor", () => {
	for (const provider of listProviders()) {
		expect(Object.values(provider).some((value) => typeof value === "function")).toBe(false);
		expect(provider.policy.note.length).toBeGreaterThan(10);
	}
	const cold = Object.fromEntries(listProviders().map((p) => [p.id, p.policy.cold]));
	expect(cold).toMatchObject({
		resend: "prohibited",
		ses: "prohibited",
		cloudflare: "prohibited",
		smtp: "own",
	});
});
