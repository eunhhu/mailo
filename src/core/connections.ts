import { isEmail } from "../lib/email";
import { newId, randomToken } from "../lib/ids";
import { POSTMARK_HOOK_USER } from "../providers/postmark";
import { getAdapter, hasAdapter } from "../providers/registry";
import type { AdapterContext, Credentials, ProviderAdapter, SendError } from "../providers/types";
import { MINUTE } from "../shared/time";
import type {
	Connection,
	ConnectionHealth,
	ProviderDomain,
	Stream,
	VerifyResult,
	Warmup,
} from "../shared/types";
import { STREAMS } from "../shared/types";
import { type Ctx, UserError, notFound } from "./ctx";
import { getSettings, publicUrl } from "./settings";
import { effectiveLimit, usedToday } from "./usage";

export interface ConnectionRow {
	id: string;
	provider: string;
	name: string;
	config: string;
	secrets: string;
	enabled: number;
	streams: string;
	policy_accepted_at: number | null;
	rate_per_sec: number;
	daily_limit: number | null;
	warmup: string | null;
	hook_token: string;
	failures: number;
	cooldown_until: number | null;
	last_error: string | null;
	last_error_at: number | null;
	last_ok_at: number | null;
	last_event_at: number | null;
	verified_at: number | null;
	verify_info: string | null;
	created_at: number;
}

export interface ConnectionInput {
	provider: string;
	name: string;
	/** Public and secret fields together; an empty secret means "keep the stored one". */
	values: Record<string, string | number | boolean>;
	enabled?: boolean;
	streams?: Stream[];
	policyAccepted?: boolean;
	ratePerSec?: number;
	dailyLimit?: number | null;
	warmup?: Omit<Warmup, "startedAt"> | null;
}

export function connectionRows(ctx: Ctx): ConnectionRow[] {
	return ctx.db.all<ConnectionRow>("SELECT * FROM connections ORDER BY created_at");
}

export function connectionRow(ctx: Ctx, id: string): ConnectionRow {
	return (
		ctx.db.get<ConnectionRow>("SELECT * FROM connections WHERE id = ?", id) ??
		notFound("발송 서비스")
	);
}

export function credentials(ctx: Ctx, row: ConnectionRow): Credentials {
	return { ...JSON.parse(row.config), ...ctx.box.open<Credentials>(row.secrets) };
}

export function adapterContext(
	ctx: Ctx,
	connectionId: string,
	emit?: AdapterContext["emit"],
): AdapterContext {
	return { connectionId, fetch: ctx.fetch, now: ctx.now, emit };
}

/** Streams a vendor's terms leave open without a separate agreement. */
export function permittedStreams(adapter: ProviderAdapter): Stream[] {
	return STREAMS.filter((stream) => {
		if (stream === "cold") return adapter.policy.cold === "own";
		if (stream === "marketing") return !adapter.policy.transactionalOnly;
		return true;
	});
}

export function toConnection(ctx: Ctx, row: ConnectionRow): Connection {
	const warmup = row.warmup ? (JSON.parse(row.warmup) as Warmup) : null;
	const cooling = row.cooldown_until !== null && row.cooldown_until > ctx.now();
	const health: ConnectionHealth = !row.enabled
		? "paused"
		: cooling
			? row.failures > 0
				? "failing"
				: "cooling"
			: "healthy";
	const secrets = ctx.box.open<Record<string, unknown>>(row.secrets);
	return {
		id: row.id,
		provider: row.provider,
		name: row.name,
		config: JSON.parse(row.config),
		secretsSet: Object.keys(secrets).filter((key) => secrets[key]),
		enabled: Boolean(row.enabled),
		streams: JSON.parse(row.streams),
		policyAcceptedAt: row.policy_accepted_at,
		ratePerSec: row.rate_per_sec,
		dailyLimit: row.daily_limit,
		warmup,
		health,
		failures: row.failures,
		cooldownUntil: cooling ? row.cooldown_until : null,
		lastError: row.last_error,
		lastErrorAt: row.last_error_at,
		lastOkAt: row.last_ok_at,
		lastEventAt: row.last_event_at,
		verifiedAt: row.verified_at,
		verifyInfo: row.verify_info ? JSON.parse(row.verify_info) : null,
		hookUrl: `${publicUrl(ctx)}/hooks/${row.id}`,
		hookUser: row.provider === "postmark" ? POSTMARK_HOOK_USER : undefined,
		sentToday: usedToday(ctx, `connection:${row.id}`),
		effectiveDailyLimit: effectiveLimit(ctx, row.daily_limit, warmup),
		createdAt: row.created_at,
	};
}

export function listConnections(ctx: Ctx): Connection[] {
	return connectionRows(ctx).map((row) => toConnection(ctx, row));
}

/** The generated webhook password. Shown on request only, for vendors that can't sign their calls. */
export function hookToken(ctx: Ctx, id: string): string {
	return connectionRow(ctx, id).hook_token;
}

function splitValues(
	adapter: ProviderAdapter,
	values: ConnectionInput["values"],
	stored: Credentials = {},
) {
	const config: Record<string, string | number | boolean> = {};
	const secrets: Record<string, string> = {};
	const fields = adapter.webhook.field
		? [...adapter.fields, adapter.webhook.field]
		: adapter.fields;
	for (const field of fields) {
		const given = values[field.key];
		if (field.type === "secret") {
			const value = String(given ?? "").trim() || String(stored[field.key] ?? "");
			if (value) secrets[field.key] = value;
		} else {
			const value = given ?? stored[field.key] ?? field.default ?? "";
			config[field.key] =
				field.type === "number" ? Number(value) : typeof value === "string" ? value.trim() : value;
		}
		const present = field.type === "secret" ? secrets[field.key] : config[field.key];
		if (field.required && (present === "" || present === undefined)) {
			throw new UserError(`${field.label}을(를) 입력하세요`);
		}
		if (field.type === "number" && Number.isNaN(config[field.key]))
			throw new UserError(`${field.label}은(는) 숫자여야 합니다`);
		if (
			field.type === "select" &&
			field.options &&
			!field.options.some((o) => o.value === config[field.key])
		) {
			throw new UserError(`${field.label} 값이 올바르지 않습니다`);
		}
	}
	return { config, secrets };
}

function resolveAdapter(provider: string): ProviderAdapter {
	if (!hasAdapter(provider)) throw new UserError("지원하지 않는 발송 서비스입니다");
	return getAdapter(provider);
}

/** Tries credentials without storing them, so a typo never becomes a saved connection. */
export async function testCredentials(
	ctx: Ctx,
	provider: string,
	values: ConnectionInput["values"],
	existingId?: string,
): Promise<VerifyResult> {
	const adapter = resolveAdapter(provider);
	const stored = existingId ? credentials(ctx, connectionRow(ctx, existingId)) : {};
	const { config, secrets } = splitValues(adapter, values, stored);
	try {
		return await adapter.verify(
			{ ...config, ...secrets },
			adapterContext(ctx, existingId ?? "test"),
		);
	} catch (error) {
		return { ok: false, message: (error as Error).message };
	}
}

function checkStreams(adapter: ProviderAdapter, streams: Stream[], accepted: boolean): void {
	const allowed = permittedStreams(adapter);
	if (!accepted && streams.some((stream) => !allowed.includes(stream))) {
		throw new UserError(
			`${adapter.label} 약관이 제한하는 발송 유형입니다. 별도 합의가 있을 때만 확인에 체크하고 켜세요`,
		);
	}
}

export function createConnection(
	ctx: Ctx,
	input: ConnectionInput,
	verified?: VerifyResult,
): Connection {
	const adapter = resolveAdapter(input.provider);
	const { config, secrets } = splitValues(adapter, input.values);
	const streams = input.streams ?? permittedStreams(adapter);
	checkStreams(adapter, streams, Boolean(input.policyAccepted));
	const now = ctx.now();
	const id = newId("con", now);
	ctx.db.run(
		`INSERT INTO connections (id, provider, name, config, secrets, enabled, streams, policy_accepted_at, rate_per_sec,
			daily_limit, warmup, hook_token, verified_at, verify_info, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id,
		adapter.id,
		input.name.trim() || adapter.label,
		JSON.stringify(config),
		ctx.box.seal(secrets),
		input.enabled ?? true,
		JSON.stringify(streams),
		input.policyAccepted ? now : null,
		input.ratePerSec ?? verified?.suggestedRate ?? adapter.defaults.ratePerSec,
		input.dailyLimit !== undefined
			? input.dailyLimit
			: (verified?.suggestedDailyLimit ?? adapter.defaults.dailyLimit),
		input.warmup ? JSON.stringify({ ...input.warmup, startedAt: now }) : null,
		randomToken(),
		verified?.ok ? now : null,
		verified ? JSON.stringify(verified) : null,
		now,
		now,
	);
	ctx.bus.emit("connections");
	return toConnection(ctx, connectionRow(ctx, id));
}

export function updateConnection(
	ctx: Ctx,
	id: string,
	patch: Partial<ConnectionInput>,
): Connection {
	const row = connectionRow(ctx, id);
	const adapter = getAdapter(row.provider);
	const { config, secrets } = splitValues(adapter, patch.values ?? {}, credentials(ctx, row));
	const streams = patch.streams ?? (JSON.parse(row.streams) as Stream[]);
	const acceptedAt = patch.policyAccepted
		? (row.policy_accepted_at ?? ctx.now())
		: row.policy_accepted_at;
	checkStreams(adapter, streams, acceptedAt !== null);
	const before = row.warmup ? (JSON.parse(row.warmup) as Warmup) : null;
	const warmup =
		patch.warmup === undefined
			? before
			: patch.warmup
				? { ...patch.warmup, startedAt: before?.enabled ? before.startedAt : ctx.now() }
				: null;
	ctx.db.run(
		`UPDATE connections SET name = ?, config = ?, secrets = ?, enabled = ?, streams = ?, policy_accepted_at = ?,
			rate_per_sec = ?, daily_limit = ?, warmup = ?, updated_at = ? WHERE id = ?`,
		patch.name?.trim() || row.name,
		JSON.stringify(config),
		ctx.box.seal(secrets),
		patch.enabled ?? Boolean(row.enabled),
		JSON.stringify(streams),
		acceptedAt,
		patch.ratePerSec ?? row.rate_per_sec,
		patch.dailyLimit !== undefined ? patch.dailyLimit : row.daily_limit,
		warmup ? JSON.stringify(warmup) : null,
		ctx.now(),
		id,
	);
	// New credentials or a manual re-enable deserve a clean slate.
	if (patch.values || patch.enabled) resetHealth(ctx, id);
	adapter.dispose?.(id);
	ctx.bus.emit("connections");
	return toConnection(ctx, connectionRow(ctx, id));
}

export async function verifyConnection(ctx: Ctx, id: string): Promise<Connection> {
	const row = connectionRow(ctx, id);
	const result = await testCredentials(ctx, row.provider, {}, id);
	ctx.db.run(
		"UPDATE connections SET verify_info = ?, verified_at = CASE WHEN ? THEN ? ELSE verified_at END WHERE id = ?",
		JSON.stringify(result),
		result.ok,
		ctx.now(),
		id,
	);
	if (result.ok) resetHealth(ctx, id);
	ctx.bus.emit("connections");
	return toConnection(ctx, connectionRow(ctx, id));
}

/** One click instead of copying a URL out and a signing key back in. */
export async function installWebhook(ctx: Ctx, id: string): Promise<Connection> {
	const row = connectionRow(ctx, id);
	const adapter = getAdapter(row.provider);
	if (!adapter.installWebhook)
		throw new UserError("이 서비스는 웹훅 자동 등록을 지원하지 않습니다");
	const base = getSettings(ctx).publicUrl;
	if (!base.startsWith("https://")) {
		throw new UserError(
			"외부에서 접속할 수 있는 https 공개 주소가 있어야 합니다. 설정에서 먼저 등록하세요",
		);
	}
	const values = await adapter
		.installWebhook(`${base}/hooks/${id}`, credentials(ctx, row), adapterContext(ctx, id))
		.catch((error: Error) => {
			throw new UserError(error.message, 502);
		});
	return updateConnection(ctx, id, { values });
}

function domainApi(ctx: Ctx, id: string) {
	const row = connectionRow(ctx, id);
	const { domains } = getAdapter(row.provider);
	if (!domains) throw new UserError("이 서비스의 도메인은 해당 서비스 콘솔에서 관리하세요");
	const creds = credentials(ctx, row);
	const context = adapterContext(ctx, id);
	const guard = <T>(promise: Promise<T>) =>
		promise.catch((error: Error) => {
			throw new UserError(error.message, 502);
		});
	return {
		list: () => guard(domains.list(creds, context)),
		create: (name: string) => guard(domains.create(name, creds, context)),
		verify: (domainId: string) => guard(domains.verify(domainId, creds, context)),
	};
}

export const listProviderDomains = (ctx: Ctx, id: string): Promise<ProviderDomain[]> =>
	domainApi(ctx, id).list();
export const verifyProviderDomain = (ctx: Ctx, id: string, domainId: string): Promise<void> =>
	domainApi(ctx, id).verify(domainId);

export function createProviderDomain(ctx: Ctx, id: string, name: string): Promise<ProviderDomain> {
	const clean = name.trim().toLowerCase();
	if (!isEmail(`a@${clean}`)) throw new UserError("도메인 형식이 올바르지 않습니다");
	return domainApi(ctx, id).create(clean);
}

export function deleteConnection(ctx: Ctx, id: string): void {
	const row = connectionRow(ctx, id);
	const inFlight = ctx.db.get<{ n: number }>(
		"SELECT COUNT(*) AS n FROM messages WHERE connection_id = ? AND status = 'sending'",
		id,
	);
	if (inFlight?.n)
		throw new UserError("지금 발송 중인 메일이 있습니다. 잠시 후 다시 시도하세요", 409);
	ctx.db.tx(() => {
		ctx.db.run("DELETE FROM connections WHERE id = ?", id);
		for (const route of ctx.db.all<{ id: string; targets: string }>(
			"SELECT id, targets FROM routes",
		)) {
			const targets = (JSON.parse(route.targets) as { connectionId: string }[]).filter(
				(t) => t.connectionId !== id,
			);
			ctx.db.run("UPDATE routes SET targets = ? WHERE id = ?", JSON.stringify(targets), route.id);
		}
		for (const sender of ctx.db.all<{ id: string; connection_ids: string }>(
			"SELECT id, connection_ids FROM senders",
		)) {
			const ids = (JSON.parse(sender.connection_ids) as string[]).filter((x) => x !== id);
			ctx.db.run(
				"UPDATE senders SET connection_ids = ? WHERE id = ?",
				JSON.stringify(ids),
				sender.id,
			);
		}
	});
	getAdapter(row.provider).dispose?.(id);
	ctx.bus.emit("connections");
}

function resetHealth(ctx: Ctx, id: string): void {
	ctx.db.run(
		"UPDATE connections SET failures = 0, cooldown_until = NULL, last_error = NULL, last_error_at = NULL WHERE id = ?",
		id,
	);
}

export function recordSuccess(ctx: Ctx, row: ConnectionRow): void {
	ctx.db.run(
		"UPDATE connections SET failures = 0, cooldown_until = NULL, last_ok_at = ? WHERE id = ?",
		ctx.now(),
		row.id,
	);
}

const TRIP_AFTER = 3;

/** Circuit breaker. Returns nothing; the router reads the cooldown on its next pass. */
export function recordFailure(
	ctx: Ctx,
	row: ConnectionRow,
	error: SendError,
	midnight: number,
): void {
	const now = ctx.now();
	let cooldown: number | null = null;
	let failures = row.failures;
	switch (error.kind) {
		case "rate_limited":
			cooldown = now + Math.max(500, error.retryAfterMs ?? 2000);
			break;
		case "quota":
			cooldown = error.retryAfterMs
				? now + error.retryAfterMs
				: Math.min(midnight, now + 60 * MINUTE);
			failures += 1;
			break;
		case "auth":
			cooldown = now + 15 * MINUTE;
			failures += 1;
			break;
		case "transient":
		case "unknown":
			failures =
				(ctx.db.get<{ failures: number }>("SELECT failures FROM connections WHERE id = ?", row.id)
					?.failures ?? 0) + 1;
			if (failures >= TRIP_AFTER)
				cooldown = now + Math.min(30 * MINUTE, MINUTE * 2 ** (failures - TRIP_AFTER));
			break;
		default:
			// The message or sender was at fault, not the connection.
			return;
	}
	ctx.db.run(
		`UPDATE connections SET failures = ?, cooldown_until = COALESCE(?, cooldown_until),
			last_error = ?, last_error_at = ? WHERE id = ?`,
		failures,
		cooldown,
		error.message.slice(0, 500),
		now,
		row.id,
	);
	ctx.bus.emit("connections");
}
