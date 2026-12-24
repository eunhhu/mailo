import type {
	Address,
	Attachment,
	ProviderDomain,
	ProviderInfo,
	Stream,
	VerifyResult,
} from "../shared/types";

/** One message, one recipient. Fan-out happens before the queue so results are always per person. */
export interface OutboundMessage {
	id: string;
	idempotencyKey: string;
	from: Address;
	to: Address;
	replyTo?: string | null;
	subject: string;
	html: string | null;
	text: string;
	headers: Record<string, string>;
	stream: Stream;
	tags: string[];
	attachments: Attachment[];
}

export type Credentials = Record<string, string | number | boolean | undefined>;

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface AdapterContext {
	connectionId: string;
	fetch: Fetch;
	now: () => number;
	/** Used only by the sandbox to play back simulated webhooks. */
	emit?: (event: ProviderEvent, delayMs: number) => void;
}

export interface SendResult {
	providerMessageId: string;
	/** Message-ID header without angle brackets, when the vendor tells us. Needed for threading. */
	rfcMessageId?: string;
}

/**
 * What a refusal means for the pipeline:
 * - recipient / message: this mail can never go out, stop.
 * - sender / auth / quota / transient: this connection can't carry it, another one may.
 * - rate_limited: the same connection can, a little later.
 * - unknown: the request may have been accepted. Never resend blindly.
 */
export type SendErrorKind =
	| "recipient"
	| "message"
	| "sender"
	| "auth"
	| "quota"
	| "rate_limited"
	| "transient"
	| "unknown";

export class SendError extends Error {
	readonly code: string;
	readonly retryAfterMs?: number;
	readonly hardBounce: boolean;
	/** For `unknown`: asking again can't settle it, not even with the same idempotency key. */
	readonly final: boolean;

	constructor(
		readonly kind: SendErrorKind,
		message: string,
		options: {
			code?: string | number;
			retryAfterMs?: number;
			hardBounce?: boolean;
			final?: boolean;
		} = {},
	) {
		super(message);
		this.code = String(options.code ?? kind);
		this.retryAfterMs = options.retryAfterMs;
		this.hardBounce = options.hardBounce ?? false;
		this.final = options.final ?? false;
	}
}

export type EventType =
	| "delivered"
	| "deferred"
	| "bounced"
	| "soft_bounced"
	| "complained"
	| "unsubscribed"
	| "opened"
	| "clicked"
	| "failed"
	| "accepted";

export interface ProviderEvent {
	type: EventType;
	/** Stable across redeliveries of the same event. */
	dedupeId: string;
	at: number;
	mailoId?: string;
	providerMessageId?: string;
	rfcMessageId?: string;
	recipient?: string;
	detail?: string;
	bot?: boolean;
}

export interface HookRequest {
	headers: Headers;
	body: string;
	/** Per-connection secret Mailo generated, for vendors that authenticate with basic or bearer. */
	hookToken: string;
}

export interface HookResult {
	events: ProviderEvent[];
	/** SNS sends a link that has to be visited once before events flow. */
	confirmUrl?: string;
}

export class HookRejected extends Error {}

export interface ProviderAdapter extends ProviderInfo {
	send(message: OutboundMessage, creds: Credentials, ctx: AdapterContext): Promise<SendResult>;
	/**
	 * Sends up to `batchSize` mails in one request, results in the same order. All or nothing: a thrown error means
	 * none were accepted, except `unknown`, which is retried with the same key and the same mails.
	 */
	sendBatch?(
		messages: OutboundMessage[],
		idempotencyKey: string,
		creds: Credentials,
		ctx: AdapterContext,
	): Promise<SendResult[]>;
	verify(creds: Credentials, ctx: AdapterContext): Promise<VerifyResult>;
	parseWebhook?(request: HookRequest, creds: Credentials, ctx: AdapterContext): Promise<HookResult>;
	/** Registers the webhook at the vendor and returns the secret fields to store. */
	installWebhook?(
		endpoint: string,
		creds: Credentials,
		ctx: AdapterContext,
	): Promise<Record<string, string>>;
	domains?: {
		list(creds: Credentials, ctx: AdapterContext): Promise<ProviderDomain[]>;
		create(name: string, creds: Credentials, ctx: AdapterContext): Promise<ProviderDomain>;
		verify(id: string, creds: Credentials, ctx: AdapterContext): Promise<void>;
	};
	/** Drop pooled sockets after credentials change. */
	dispose?(connectionId: string): void;
}
