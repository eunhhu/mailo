import { createHash } from "node:crypto";
import { domainOf, mailboxProvider } from "../lib/email";
import { newId } from "../lib/ids";
import { getAdapter } from "../providers/registry";
import type {
	Route,
	RouteMatch,
	RouteStrategy,
	RouteTarget,
	RouteTrace,
	Stream,
	Warmup,
} from "../shared/types";
import { type ConnectionRow, connectionRows } from "./connections";
import { type Ctx, UserError, notFound } from "./ctx";
import { effectiveLimit, nextLocalMidnight, usedToday } from "./usage";

interface RouteRow {
	id: string;
	name: string;
	position: number;
	enabled: number;
	match: string;
	strategy: RouteStrategy;
	targets: string;
}

export interface RouteInput {
	/** Decides weighted picks. The message id keeps retries of one mail on a stable order. */
	seed: string;
	stream: Stream;
	tags: string[];
	to: string;
	senderId: string | null;
	campaignId: string | null;
}

export interface RouteOptions {
	/** Connections already refused for this message. */
	exclude?: Set<string>;
	/** Keep a conversation on the connection that started it, while that one is usable. */
	sticky?: string | null;
	/** Only this connection may carry it: a connection test, or a retry whose first copy may already be on its way. */
	pinned?: string | null;
}

export interface RoutePlan {
	trace: RouteTrace;
	rows: ConnectionRow[];
}

function toRoute(row: RouteRow): Route {
	return {
		id: row.id,
		name: row.name,
		position: row.position,
		enabled: Boolean(row.enabled),
		match: JSON.parse(row.match),
		strategy: row.strategy,
		targets: JSON.parse(row.targets),
	};
}

export function listRoutes(ctx: Ctx): Route[] {
	return ctx.db.all<RouteRow>("SELECT * FROM routes ORDER BY position").map(toRoute);
}

export function saveRoute(ctx: Ctx, input: Omit<Route, "id" | "position">, id?: string): Route {
	if (input.targets.length === 0) throw new UserError("발송 서비스를 하나 이상 고르세요");
	const known = new Set(connectionRows(ctx).map((row) => row.id));
	if (input.targets.some((target) => !known.has(target.connectionId)))
		throw new UserError("삭제된 발송 서비스가 포함되어 있습니다");
	const values = [
		input.name.trim() || "새 규칙",
		input.enabled,
		JSON.stringify(input.match),
		input.strategy,
		JSON.stringify(input.targets),
	] as const;
	const routeId = id ?? newId("rt", ctx.now());
	if (id) {
		if (
			!ctx.db.run(
				"UPDATE routes SET name = ?, enabled = ?, match = ?, strategy = ?, targets = ? WHERE id = ?",
				...values,
				id,
			)
		) {
			notFound("규칙");
		}
	} else {
		ctx.db.run(
			`INSERT INTO routes (name, enabled, match, strategy, targets, id, position, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM routes), ?)`,
			...values,
			routeId,
			ctx.now(),
		);
	}
	return toRoute(ctx.db.get<RouteRow>("SELECT * FROM routes WHERE id = ?", routeId) as RouteRow);
}

export function deleteRoute(ctx: Ctx, id: string): void {
	if (!ctx.db.run("DELETE FROM routes WHERE id = ?", id)) notFound("규칙");
}

export function reorderRoutes(ctx: Ctx, ids: string[]): Route[] {
	ctx.db.tx(() => {
		ids.forEach((id, index) =>
			ctx.db.run("UPDATE routes SET position = ? WHERE id = ?", index + 1, id),
		);
	});
	return listRoutes(ctx);
}

const STREAM_LABEL: Record<Stream, string> = {
	transactional: "트랜잭션",
	marketing: "마케팅",
	cold: "콜드",
};

function mismatch(
	match: RouteMatch,
	input: RouteInput,
	domain: string,
	provider: string,
): string | null {
	const miss = (list: string[] | undefined, value: string | null) =>
		Boolean(list?.length) && !(value && list?.includes(value));
	if (miss(match.streams, input.stream)) return "발송 유형이 다릅니다";
	if (miss(match.recipientDomains, domain)) return "수신 도메인이 다릅니다";
	if (miss(match.recipientProviders, provider)) return "수신 메일 서비스가 다릅니다";
	if (miss(match.senderIds, input.senderId)) return "발신 주소가 다릅니다";
	if (miss(match.campaignIds, input.campaignId)) return "캠페인이 다릅니다";
	if (match.tags?.length && !match.tags.some((tag) => input.tags.includes(tag)))
		return "태그가 없습니다";
	return null;
}

/** Uniform in (0, 1), fixed for a given message and connection. */
function draw(seed: string, id: string): number {
	return (
		(createHash("sha256").update(`${seed}:${id}`).digest().readUInt32BE(0) + 1) / (2 ** 32 + 1)
	);
}

/**
 * Picks who may carry a message, best first, and records why everyone else was left out.
 * Pure with respect to the database: the simulator in the UI runs exactly this function.
 */
export function planRoute(ctx: Ctx, input: RouteInput, options: RouteOptions = {}): RoutePlan {
	const domain = domainOf(input.to);
	const cached = ctx.db.get<{ provider: string }>(
		"SELECT provider FROM domains WHERE domain = ?",
		domain,
	);
	const provider = cached?.provider ?? mailboxProvider(domain);
	const connections = new Map(connectionRows(ctx).map((row) => [row.id, row]));

	const rules: RouteTrace["rules"] = [];
	let chosen: Route | null = null;
	for (const route of listRoutes(ctx)) {
		if (!route.enabled) continue;
		const reason = mismatch(route.match, input, domain, provider);
		rules.push({
			id: route.id,
			name: route.name,
			matched: reason === null,
			reason: reason ?? "조건이 모두 맞습니다",
		});
		if (reason === null) {
			chosen = route;
			break;
		}
	}
	const targets: RouteTarget[] = options.pinned
		? [{ connectionId: options.pinned, weight: 1 }]
		: (chosen?.targets ?? [...connections.keys()].map((id) => ({ connectionId: id, weight: 1 })));

	const sender = input.senderId
		? ctx.db.get<{ connection_ids: string }>(
				"SELECT connection_ids FROM senders WHERE id = ?",
				input.senderId,
			)
		: null;
	const allowed = sender ? (JSON.parse(sender.connection_ids) as string[]) : [];

	// The practice connection accepts everything and delivers nothing. If it could stand in for a real
	// service that is down, switched off or not allowed, lost mail would be recorded as sent.
	const real = targets.some(({ connectionId }) => {
		const row = connections.get(connectionId);
		return row && row.provider !== "sandbox" && (allowed.length === 0 || allowed.includes(row.id));
	});

	const now = ctx.now();
	const midnight = nextLocalMidnight(ctx);
	const usable: { row: ConnectionRow; weight: number; headroom: number }[] = [];
	const excluded: RouteTrace["excluded"] = [];
	let retryAt: number | null = null;

	for (const target of targets) {
		const row = connections.get(target.connectionId);
		if (!row) continue;
		const limit = effectiveLimit(
			ctx,
			row.daily_limit,
			row.warmup ? (JSON.parse(row.warmup) as Warmup) : null,
		);
		const used = usedToday(ctx, `connection:${row.id}`);
		const drop = (reason: string, until?: number) => {
			excluded.push({ connectionId: row.id, name: row.name, provider: row.provider, reason });
			if (until) retryAt = Math.min(retryAt ?? until, until);
		};
		if (!row.enabled) drop("꺼져 있습니다");
		else if (!(JSON.parse(row.streams) as Stream[]).includes(input.stream))
			drop(`${STREAM_LABEL[input.stream]} 발송이 허용되지 않습니다`);
		else if (allowed.length > 0 && !allowed.includes(row.id))
			drop("이 발신 주소에 연결되지 않은 서비스입니다");
		else if (real && row.provider === "sandbox") drop("연습용은 실제 서비스를 대신하지 않습니다");
		else if (options.exclude?.has(row.id)) drop("이번 메일에서 이미 실패했습니다");
		else if (row.cooldown_until && row.cooldown_until > now)
			drop("오류나 속도 제한으로 잠시 쉬는 중입니다", row.cooldown_until);
		else if (limit !== null && used >= limit)
			drop(`오늘 한도 ${limit.toLocaleString("ko-KR")}통을 모두 썼습니다`, midnight);
		else
			usable.push({
				row,
				weight: Math.max(0, target.weight),
				headroom: limit === null ? 1 : (limit - used) / limit,
			});
	}

	const strategy = chosen?.strategy ?? "priority";
	if (strategy === "weighted") {
		// Weighted order without replacement (Efraimidis–Spirakis): first place follows the weights exactly.
		const key = (item: (typeof usable)[number]) =>
			Math.log(draw(input.seed, item.row.id)) / Math.max(item.weight, 1e-9);
		usable.sort((a, b) => key(b) - key(a));
	} else if (strategy === "balanced") {
		usable.sort(
			(a, b) => b.headroom - a.headroom || draw(input.seed, a.row.id) - draw(input.seed, b.row.id),
		);
	}
	if (options.sticky) {
		const index = usable.findIndex((item) => item.row.id === options.sticky);
		if (index > 0) usable.unshift(...usable.splice(index, 1));
	}

	const rows = usable.map((item) => item.row);
	return {
		rows,
		trace: {
			routeId: chosen?.id ?? null,
			routeName: options.pinned ? "지정된 서비스" : (chosen?.name ?? "기본 경로"),
			strategy,
			rules,
			candidates: rows.map((row) => ({
				connectionId: row.id,
				name: row.name,
				provider: getAdapter(row.provider).label,
			})),
			excluded: excluded.map((item) => ({ ...item, provider: getAdapter(item.provider).label })),
			retryAt: rows.length ? null : retryAt,
		},
	};
}
