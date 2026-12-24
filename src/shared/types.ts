/** Contracts shared by the server and the web app. */

export type Stream = "transactional" | "marketing" | "cold";
export const STREAMS: Stream[] = ["transactional", "marketing", "cold"];

export interface Address {
	email: string;
	name?: string;
}

export interface Attachment {
	filename: string;
	contentType: string;
	/** base64 */
	content: string;
}

export interface SendWindow {
	timezone: string;
	/** 0 = Sunday. An empty list means "any time". */
	days: number[];
	start: string;
	end: string;
}

// ── Providers ────────────────────────────────────────────────────────────────

export interface ProviderField {
	key: string;
	label: string;
	type: "text" | "secret" | "select" | "number" | "boolean";
	required?: boolean;
	placeholder?: string;
	help?: string;
	options?: { value: string; label: string }[];
	default?: string | number | boolean;
}

/** How the vendor's own terms treat mail the recipient did not ask for. */
export type ColdPolicy = "prohibited" | "consent" | "own";

export interface ProviderInfo {
	id: string;
	label: string;
	tagline: string;
	docsUrl?: string;
	keyUrl?: string;
	fields: ProviderField[];
	presets?: {
		id: string;
		label: string;
		values: Record<string, string | number | boolean>;
		note?: string;
	}[];
	policy: { cold: ColdPolicy; transactionalOnly?: boolean; note: string; url?: string };
	/** `ratePerSec` counts API requests; with batching one request can carry `batchSize` mails. */
	defaults: { ratePerSec: number; dailyLimit: number | null };
	batchSize: number;
	idempotent: boolean;
	webhook: {
		mode: "signed" | "basic" | "bearer" | "none";
		field?: ProviderField;
		steps: string[];
		events: string[];
		snippet?: string;
		/** Mailo can register the webhook through the vendor's API and store the signing key itself. */
		auto?: boolean;
	};
	/** Domains can be added and verified from inside the app. */
	managesDomains?: boolean;
	/** Vendor-provided addresses that exercise delivery events without touching a real inbox. */
	testRecipients?: { email: string; label: string }[];
	/** An address that works before any domain is verified. */
	testSender?: { email: string; note: string };
}

export interface ProviderDomain {
	id: string;
	name: string;
	status: string;
	verified: boolean;
	records: {
		purpose: string;
		type: string;
		name: string;
		value: string;
		priority: number | null;
		status: string;
	}[];
}

export interface VerifyResult {
	ok: boolean;
	message: string;
	details?: { label: string; value: string }[];
	domains?: { name: string; verified: boolean }[];
	suggestedRate?: number;
	suggestedDailyLimit?: number;
}

export interface Warmup {
	enabled: boolean;
	startPerDay: number;
	/** Daily growth in percent. */
	growth: number;
	startedAt: number;
}

export type ConnectionHealth = "healthy" | "cooling" | "failing" | "paused";

export interface Connection {
	id: string;
	provider: string;
	name: string;
	config: Record<string, string | number | boolean>;
	/** Which secrets are stored. Values never leave the server. */
	secretsSet: string[];
	enabled: boolean;
	streams: Stream[];
	policyAcceptedAt: number | null;
	ratePerSec: number;
	dailyLimit: number | null;
	warmup: Warmup | null;
	health: ConnectionHealth;
	failures: number;
	cooldownUntil: number | null;
	lastError: string | null;
	lastErrorAt: number | null;
	lastOkAt: number | null;
	lastEventAt: number | null;
	verifiedAt: number | null;
	verifyInfo: VerifyResult | null;
	hookUrl: string;
	hookUser?: string;
	sentToday: number;
	effectiveDailyLimit: number | null;
	createdAt: number;
}

// ── Senders ──────────────────────────────────────────────────────────────────

export interface DnsCheck {
	checkedAt: number;
	spf: { ok: boolean; value: string | null };
	dmarc: { ok: boolean; value: string | null; policy: string | null };
	mx: { ok: boolean; value: string | null };
}

export interface Sender {
	id: string;
	name: string;
	email: string;
	replyTo: string | null;
	signature: string;
	dailyLimit: number | null;
	/** Empty means every connection may carry this sender. */
	connectionIds: string[];
	dns: DnsCheck | null;
	mailbox: {
		host: string;
		port: number;
		user: string;
		lastCheckedAt: number | null;
		error: string | null;
	} | null;
	sentToday: number;
	createdAt: number;
}

// ── Routing ──────────────────────────────────────────────────────────────────

export type RouteStrategy = "priority" | "weighted" | "balanced";

export interface RouteMatch {
	streams?: Stream[];
	tags?: string[];
	senderIds?: string[];
	campaignIds?: string[];
	recipientDomains?: string[];
	recipientProviders?: string[];
}

export interface RouteTarget {
	connectionId: string;
	weight: number;
}

export interface Route {
	id: string;
	name: string;
	position: number;
	enabled: boolean;
	match: RouteMatch;
	strategy: RouteStrategy;
	targets: RouteTarget[];
}

export interface RouteTrace {
	routeId: string | null;
	routeName: string;
	strategy: RouteStrategy;
	rules: { id: string; name: string; matched: boolean; reason: string }[];
	candidates: { connectionId: string; name: string; provider: string }[];
	excluded: { connectionId: string; name: string; provider: string; reason: string }[];
	retryAt: number | null;
}

// ── Contacts ─────────────────────────────────────────────────────────────────

export type ContactStatus = "active" | "unsubscribed" | "bounced" | "complained";

export interface Contact {
	id: string;
	email: string;
	firstName: string;
	lastName: string;
	company: string;
	attrs: Record<string, string>;
	tags: string[];
	status: ContactStatus;
	mailboxProvider: string;
	hasMx: boolean | null;
	source: string;
	lastContactedAt: number | null;
	createdAt: number;
}

export interface ImportResult {
	created: number;
	updated: number;
	invalid: { row: number; value: string; reason: string }[];
	invalidCount: number;
	duplicates: number;
	suppressed: number;
	noMx: number;
	role: number;
}

export type SuppressionReason = "unsubscribe" | "hard_bounce" | "complaint" | "manual";

export interface Suppression {
	id: string;
	kind: "email" | "domain";
	value: string;
	reason: SuppressionReason;
	source: string;
	createdAt: number;
}

export interface Template {
	id: string;
	name: string;
	subject: string;
	body: string;
	format: BodyFormat;
	updatedAt: number;
}

// ── Campaigns ────────────────────────────────────────────────────────────────

export type BodyFormat = "text" | "html";
export type CampaignStatus =
	| "draft"
	| "scheduled"
	| "running"
	| "paused"
	| "completed"
	| "archived";
export type StepCondition = "always" | "not_opened" | "not_clicked";

export interface Variant {
	id: string;
	subject: string;
	body: string;
	format: BodyFormat;
	weight: number;
}

export interface Step {
	id: string;
	delayMinutes: number;
	condition: StepCondition;
	/** Follow up as a reply in the same thread. */
	sameThread: boolean;
	variants: Variant[];
}

export interface Audience {
	tags: string[];
	excludeTags: string[];
	/** Skip people already in another running campaign. */
	skipBusy: boolean;
	/** Skip people mailed by a campaign within this many days. 0 disables. */
	quietDays: number;
}

export interface Pacing {
	dailyLimit: number | null;
	gapSeconds: number;
	jitterSeconds: number;
}

export interface Guard {
	enabled: boolean;
	maxBounceRate: number;
	maxComplaintRate: number;
	minSample: number;
}

export interface CampaignInput {
	name: string;
	stream: Exclude<Stream, "transactional">;
	senderIds: string[];
	audience: Audience;
	window: SendWindow;
	pacing: Pacing;
	tracking: { opens: boolean; clicks: boolean };
	guard: Guard;
	adLabel: boolean;
	stopOnReply: boolean;
	startAt: number | null;
	steps: Step[];
}

export interface CampaignStats {
	enrolled: number;
	active: number;
	finished: number;
	queued: number;
	sent: number;
	delivered: number;
	opened: number;
	clicked: number;
	replied: number;
	bounced: number;
	complained: number;
	unsubscribed: number;
	failed: number;
}

export interface Campaign extends CampaignInput {
	id: string;
	status: CampaignStatus;
	pauseReason: string | null;
	createdAt: number;
	launchedAt: number | null;
	completedAt: number | null;
	/** Sends ahead of this one on the same service. Only a running campaign can be waiting. */
	waitingFor: { id: string; name: string; remaining: number }[] | null;
	stats: CampaignStats;
}

export interface PreflightItem {
	level: "error" | "warn" | "ok";
	code: string;
	title: string;
	detail: string;
	href?: string;
}

export interface Preflight {
	ok: boolean;
	audience: number;
	excluded: { reason: string; count: number }[];
	estimatedDays: number | null;
	items: PreflightItem[];
}

export interface Enrollment {
	id: string;
	contactId: string;
	email: string;
	name: string;
	company: string;
	status: string;
	stepIndex: number;
	nextRunAt: number | null;
	note: string | null;
	updatedAt: number;
}

// ── CSV bulk send ────────────────────────────────────────────────────────────

export interface BulkRow {
	line: number;
	email: string;
	status: "ready" | "invalid" | "duplicate" | "blocked" | "incomplete";
	reason: string | null;
	variables: Record<string, string>;
	preview?: { subject: string; html: string; text: string };
}

export interface BulkAnalysis {
	total: number;
	ready: number;
	invalid: number;
	duplicate: number;
	blocked: number;
	incomplete: number;
	/** Shared inboxes such as info@, counted inside `ready`. */
	role: number;
	columns: { header: string; field: string; filled: number; samples: string[] }[];
	missing: { name: string; count: number }[];
	rows: BulkRow[];
	problems: BulkRow[];
}

// ── Messages ─────────────────────────────────────────────────────────────────

export type MessageStatus =
	| "queued"
	| "sending"
	| "sent"
	| "delivered"
	| "bounced"
	| "complained"
	| "failed"
	| "suppressed"
	| "cancelled"
	| "uncertain";

export interface MessageSummary {
	id: string;
	stream: Stream;
	status: MessageStatus;
	campaignId: string | null;
	campaignName: string | null;
	contactId: string | null;
	to: string;
	from: string;
	subject: string;
	connectionId: string | null;
	connectionName: string | null;
	provider: string | null;
	error: string | null;
	holdReason: string | null;
	sendAt: number;
	createdAt: number;
	sentAt: number | null;
	deliveredAt: number | null;
	openedAt: number | null;
	clickedAt: number | null;
	repliedAt: number | null;
}

export interface MessageDetail extends MessageSummary {
	html: string | null;
	text: string;
	headers: Record<string, string>;
	tags: string[];
	providerMessageId: string | null;
	rfcMessageId: string | null;
	attempts: {
		id: string;
		connectionName: string;
		provider: string;
		startedAt: number;
		finishedAt: number | null;
		outcome: string | null;
		code: string | null;
		error: string | null;
		trace: RouteTrace | null;
	}[];
	events: { id: string; type: string; at: number; detail: string | null; bot: boolean }[];
}

export interface Reply {
	id: string;
	messageId: string | null;
	campaignId: string | null;
	campaignName: string | null;
	contactId: string | null;
	from: string;
	fromName: string;
	subject: string;
	text: string;
	auto: boolean;
	read: boolean;
	receivedAt: number;
}

// ── Workspace ────────────────────────────────────────────────────────────────

export interface Settings {
	company: string;
	address: string;
	publicUrl: string;
	timezone: string;
	footer: string;
	adLabel: boolean;
	guard: Guard;
}

export interface ApiKey {
	id: string;
	name: string;
	prefix: string;
	createdAt: number;
	lastUsedAt: number | null;
}

export interface Overview {
	today: {
		sent: number;
		delivered: number;
		opened: number;
		clicked: number;
		replied: number;
		bounced: number;
		complained: number;
	};
	last30: {
		sent: number;
		delivered: number;
		opened: number;
		clicked: number;
		replied: number;
		bounced: number;
		complained: number;
	};
	series: { day: string; transactional: number; marketing: number; cold: number }[];
	queue: {
		queued: number;
		sending: number;
		held: number;
		uncertain: number;
		nextAt: number | null;
	};
	connections: Connection[];
	campaigns: Campaign[];
	unreadReplies: number;
	setup: {
		connection: boolean;
		sender: boolean;
		contacts: boolean;
		publicUrl: boolean;
		campaign: boolean;
	};
}

export interface Session {
	username: string;
	timezone: string;
}

export const RECIPIENT_PROVIDERS: Record<string, string> = {
	google: "Google",
	microsoft: "Microsoft",
	naver: "네이버",
	kakao: "카카오·다음",
	yahoo: "Yahoo",
	apple: "Apple",
	other: "그 외",
};
