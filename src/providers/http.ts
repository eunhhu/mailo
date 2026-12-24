import { type AdapterContext, HookRejected, SendError } from "./types";

export const USER_AGENT = "mailo/1.0";
const TIMEOUT_MS = 30_000;

/** Failures that happen before a byte of the request is sent, so nothing can have been accepted. */
const NEVER_SENT = new Set([
	"ConnectionRefused",
	"FailedToOpenSocket",
	"ECONNREFUSED",
	"ENOTFOUND",
	"EAI_AGAIN",
	"ENETUNREACH",
	"EHOSTUNREACH",
	"CERT_HAS_EXPIRED",
	"DEPTH_ZERO_SELF_SIGNED_CERT",
	"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

export interface HttpReply {
	status: number;
	headers: Headers;
	text: string;
	// biome-ignore lint/suspicious/noExplicitAny: vendor payloads are validated at the point of use
	json: any;
}

export async function call(
	ctx: AdapterContext,
	url: string,
	init: RequestInit,
): Promise<HttpReply> {
	const headers = new Headers(init.headers);
	if (!headers.has("user-agent")) headers.set("user-agent", USER_AGENT);
	let response: Response;
	let text: string;
	try {
		response = await ctx.fetch(url, {
			...init,
			headers,
			redirect: "error",
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		text = await response.text();
	} catch (error) {
		const code = (error as { code?: string }).code ?? (error as Error).name;
		if (NEVER_SENT.has(code)) {
			throw new SendError("transient", `서버에 연결하지 못했습니다 (${code})`, { code });
		}
		throw new SendError("unknown", `응답을 받지 못해 발송 여부를 알 수 없습니다 (${code})`, {
			code,
		});
	}
	let json: unknown = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {
		// Some vendors answer with plain text; callers fall back to `text`.
	}
	return { status: response.status, headers: response.headers, text, json };
}

/** Status codes that mean the same thing at every vendor. Adapters check their own codes first. */
export function statusError(reply: HttpReply, message: string, code?: string | number): SendError {
	const detail = message || reply.text.slice(0, 300) || `HTTP ${reply.status}`;
	const options = { code: code ?? reply.status };
	if (reply.status === 401 || reply.status === 403) return new SendError("auth", detail, options);
	if (reply.status === 429) {
		return new SendError("rate_limited", detail, {
			...options,
			retryAfterMs: retryAfter(reply.headers),
		});
	}
	// A gateway in front of the API gave up; the API behind it may still have taken the message.
	if (reply.status === 502 || reply.status === 504)
		return new SendError("unknown", detail, options);
	if (reply.status >= 500 || reply.status === 408)
		return new SendError("transient", detail, options);
	return new SendError("message", detail, options);
}

export function retryAfter(headers: Headers): number | undefined {
	const raw = headers.get("retry-after");
	if (!raw) return undefined;
	const seconds = Number(raw);
	if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
	const date = Date.parse(raw);
	return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

export function text(value: unknown): string {
	return typeof value === "string"
		? value
		: value === undefined || value === null
			? ""
			: String(value);
}

export function parseHookJson(body: string): unknown {
	try {
		return JSON.parse(body);
	} catch {
		throw new HookRejected("본문이 JSON이 아닙니다");
	}
}

/** Rejects replays of an old, correctly signed request. */
export function assertFresh(
	timestampSeconds: number,
	now: number,
	toleranceSeconds = 15 * 60,
): void {
	if (
		!Number.isFinite(timestampSeconds) ||
		Math.abs(now / 1000 - timestampSeconds) > toleranceSeconds
	) {
		throw new HookRejected("서명 시각이 허용 범위를 벗어났습니다");
	}
}

/** Keeps only headers a vendor's API accepts as custom headers. */
export function omitHeaders(
	headers: Record<string, string>,
	blocked: string[],
): Record<string, string> {
	const deny = new Set(blocked.map((h) => h.toLowerCase()));
	return Object.fromEntries(
		Object.entries(headers).filter(([name]) => !deny.has(name.toLowerCase())),
	);
}
