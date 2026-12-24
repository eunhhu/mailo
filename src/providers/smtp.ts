import nodemailer, { type TransportOptions, type Transporter } from "nodemailer";
import { sha256 } from "../lib/crypto";
import { domainOf } from "../lib/email";
import { text } from "./http";
import { type Credentials, type ProviderAdapter, SendError } from "./types";

interface SmtpFailure extends Error {
	code?: string;
	command?: string;
	responseCode?: number;
	response?: string;
	timeoutType?: string;
}

const pools = new Map<string, { key: string; transport: Transporter }>();

function options(creds: Credentials, pool: boolean) {
	const port = Number(creds.port) || 587;
	return {
		host: text(creds.host),
		port,
		secure: creds.security === "tls" || (creds.security !== "starttls" && port === 465),
		requireTLS: creds.security === "starttls",
		auth: creds.username ? { user: text(creds.username), pass: text(creds.password) } : undefined,
		connectionTimeout: 10_000,
		greetingTimeout: 10_000,
		socketTimeout: 30_000,
		...(pool ? { pool: true as const, maxConnections: 5, maxMessages: 100, maxRequeues: 0 } : {}),
	};
}

function transportFor(connectionId: string, creds: Credentials): Transporter {
	const key = sha256(JSON.stringify(creds));
	const existing = pools.get(connectionId);
	if (existing?.key === key) return existing.transport;
	existing?.transport.close();
	const transport = nodemailer.createTransport(options(creds, true) as TransportOptions);
	pools.set(connectionId, { key, transport });
	return transport;
}

function toError(error: SmtpFailure): SendError {
	const detail = error.response || error.message;
	const code = error.responseCode ?? error.code;
	if (error.code === "EAUTH" || error.responseCode === 535 || error.responseCode === 530) {
		return new SendError("auth", detail, { code });
	}
	if (error.responseCode) {
		if (/\b[45]\.7\.\d+\b.*(rate|too many|quota|limit)|daily .*limit/i.test(detail)) {
			return new SendError("quota", detail, { code });
		}
		if (error.responseCode < 500 || error.responseCode === 503)
			return new SendError("transient", detail, { code });
		if (/^MAIL/i.test(error.command ?? "")) return new SendError("sender", detail, { code });
		if (/^RCPT/i.test(error.command ?? "") || error.code === "EENVELOPE") {
			const gone =
				/\b5\.1\.[0-3]\b|user unknown|no such user|does not exist|mailbox unavailable/i.test(
					detail,
				);
			return new SendError("recipient", detail, { code, hardBounce: gone });
		}
		return new SendError("message", detail, { code });
	}
	const beforeSend =
		error.code === "EDNS" ||
		error.code === "ETLS" ||
		error.command === "CONN" ||
		["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"].includes(error.timeoutType ?? "");
	return beforeSend
		? new SendError("transient", detail, { code })
		: new SendError(
				"unknown",
				`서버 응답 전에 연결이 끊겨 발송 여부를 알 수 없습니다 (${detail})`,
				{ code },
			);
}

export const smtp: ProviderAdapter = {
	id: "smtp",
	label: "SMTP",
	tagline: "Gmail, 네이버, 회사 메일, 직접 운영하는 서버까지 모두 연결합니다.",
	docsUrl: "https://nodemailer.com/smtp",
	fields: [
		{ key: "host", label: "호스트", type: "text", required: true, placeholder: "smtp.example.com" },
		{ key: "port", label: "포트", type: "number", required: true, default: 587 },
		{
			key: "security",
			label: "보안",
			type: "select",
			default: "auto",
			options: [
				{ value: "auto", label: "자동 (465는 TLS, 그 외 STARTTLS)" },
				{ value: "tls", label: "TLS" },
				{ value: "starttls", label: "STARTTLS 필수" },
			],
		},
		{ key: "username", label: "사용자 이름", type: "text", placeholder: "you@example.com" },
		{
			key: "password",
			label: "비밀번호",
			type: "secret",
			help: "2단계 인증을 쓰는 계정은 앱 비밀번호를 넣으세요.",
		},
	],
	presets: [
		{
			id: "gmail",
			label: "Gmail",
			values: { host: "smtp.gmail.com", port: 465, security: "tls" },
			note: "Google 계정 → 보안 → 앱 비밀번호에서 만든 16자리 값을 쓰세요. Gmail 정책은 원치 않는 상업 메일을 금지합니다.",
		},
		{
			id: "naver",
			label: "네이버",
			values: { host: "smtp.naver.com", port: 465, security: "tls" },
			note: "네이버 메일 → 환경설정 → POP3/IMAP 설정에서 사용함으로 바꾸고, 2단계 인증 중이면 애플리케이션 비밀번호를 쓰세요.",
		},
		{
			id: "daum",
			label: "다음",
			values: { host: "smtp.daum.net", port: 465, security: "tls" },
			note: "다음 메일 → 환경설정 → IMAP/POP3에서 사용함으로 바꾸고 앱 비밀번호를 쓰세요.",
		},
		{ id: "custom", label: "직접 입력", values: { port: 587, security: "auto" } },
	],
	policy: {
		cold: "own",
		note: "서버 운영자의 정책을 따릅니다. 직접 운영하는 서버라면 IP 평판과 반송 관리를 스스로 책임집니다.",
	},
	defaults: { ratePerSec: 1, dailyLimit: 400 },
	batchSize: 1,
	idempotent: false,
	webhook: {
		mode: "none",
		events: [],
		steps: ["SMTP는 배달 이벤트를 보내지 않습니다. 접수 단계의 거절만 바로 기록됩니다."],
	},

	async send(message, creds, ctx) {
		const messageId = `${message.id}@${domainOf(message.from.email)}`;
		try {
			await transportFor(ctx.connectionId, creds).sendMail({
				messageId: `<${messageId}>`,
				from: { name: message.from.name ?? "", address: message.from.email },
				to: { name: message.to.name ?? "", address: message.to.email },
				replyTo: message.replyTo || undefined,
				subject: message.subject,
				text: message.text,
				html: message.html ?? undefined,
				headers: message.headers,
				attachments: message.attachments.map((a) => ({
					filename: a.filename,
					contentType: a.contentType,
					content: Buffer.from(a.content, "base64"),
				})),
				disableFileAccess: true,
				disableUrlAccess: true,
			});
		} catch (error) {
			throw toError(error as SmtpFailure);
		}
		return { providerMessageId: messageId, rfcMessageId: messageId };
	},

	async verify(creds) {
		const transport = nodemailer.createTransport(options(creds, false) as TransportOptions);
		try {
			await transport.verify();
			return { ok: true, message: `${creds.host}에 로그인했습니다` };
		} catch (error) {
			return { ok: false, message: toError(error as SmtpFailure).message };
		} finally {
			transport.close();
		}
	},

	dispose(connectionId) {
		pools.get(connectionId)?.transport.close();
		pools.delete(connectionId);
	},
};
