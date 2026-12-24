import { newId, randomToken } from "../lib/ids";
import { getAdapter, hasAdapter } from "../providers/registry";
import { type OutboundMessage, SendError, type SendResult } from "../providers/types";
import { HOUR, MINUTE, SECOND, nextOpen } from "../shared/time";
import type { RouteTrace, SendWindow, Stream } from "../shared/types";
import {
	type ConnectionRow,
	adapterContext,
	credentials,
	recordFailure,
	recordSuccess,
} from "./connections";
import type { Ctx } from "./ctx";
import { advanceStatus, applyEvent, endEnrollment } from "./events";
import type { MessageRow } from "./messages";
import { waitingCampaigns } from "./queue";
import { planRoute } from "./router";
import { onSequenceSent, runSequencer } from "./sequencer";
import { blockedReason } from "./suppressions";
import { effectiveLimit, nextLocalMidnight, release, reserve, reserveMany } from "./usage";

const CONCURRENCY = 32;
/** Batch requests in the air at once, and how many bulk mails are taken off the queue for them. */
const BATCH_CONCURRENCY = 4;
const BULK_CLAIM = 400;
const LEASE_MS = 3 * MINUTE;
const MAX_ATTEMPTS = 6;
/** Vendors keep idempotency keys for 24 hours; past that a retry could send a second copy. */
const KEY_LIFETIME_MS = 23 * HOUR;
/** Waits shorter than this are slept through; longer ones go back to the queue. */
const MAX_NAP_MS = 1500;
const HOLD_RETRY_MS = MINUTE;

/** Spaces sends evenly at the connection's rate (GCRA with no burst). */
class RateGate {
	private readonly next = new Map<string, number>();

	/** Milliseconds until a slot is free. Books the slot only when the wait is acceptable. */
	take(id: string, perSecond: number, now: number, maxWait: number): number {
		const slot = Math.max(now, this.next.get(id) ?? 0);
		const wait = slot - now;
		if (wait <= maxWait) this.next.set(id, slot + SECOND / Math.max(perSecond, 0.001));
		return wait;
	}
}

interface BatchRow {
	id: string;
	connection_id: string;
	message_ids: string;
	attempts: number;
	started_at: number;
	retry_at: number;
}

/**
 * The outbound worker.
 *
 * Exactly-once can't be had over HTTP, so the rule is: never send twice unless the vendor can deduplicate.
 * An attempt row is committed before each network call. If the process dies in between, `recover` sees an
 * unfinished attempt and either retries with the same idempotency key or parks the mail as `uncertain`.
 */
export class Dispatcher {
	readonly id = randomToken(8);
	private readonly gate = new RateGate();
	private readonly inFlight = new Set<Promise<void>>();
	private singles = 0;
	private bulk = 0;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private readonly simulations = new Set<ReturnType<typeof setTimeout>>();
	private stopping = false;
	private lastRecovery = 0;

	constructor(private readonly ctx: Ctx) {}

	start(): void {
		this.stopping = false;
		const loop = () => {
			if (this.stopping) return;
			let busy = false;
			try {
				busy = this.tick();
			} catch (error) {
				console.error("dispatcher tick failed:", error);
			}
			this.timer = setTimeout(loop, busy ? 25 : 500);
		};
		loop();
	}

	async stop(): Promise<void> {
		this.stopping = true;
		if (this.timer) clearTimeout(this.timer);
		for (const timer of this.simulations) clearTimeout(timer);
		await Promise.race([Promise.allSettled(this.inFlight), Bun.sleep(10_000)]);
	}

	/** Runs until nothing is due right now. Used by tests and one-shot scripts. */
	async drain(): Promise<void> {
		for (;;) {
			this.tick();
			if (this.inFlight.size === 0) return;
			await Promise.race(this.inFlight);
		}
	}

	private tick(): boolean {
		const now = this.ctx.now();
		if (now - this.lastRecovery > 30 * SECOND) {
			this.lastRecovery = now;
			this.recover();
		}
		const produced = runSequencer(this.ctx);
		let claimed = 0;
		for (const batch of this.dueBatches()) {
			this.track("bulk", () => this.resumeBatch(batch));
			claimed++;
		}
		if (this.singles < CONCURRENCY) {
			for (const message of this.claim("transactional", CONCURRENCY - this.singles)) {
				this.track("singles", () => this.guarded(message, () => this.process(message)));
				claimed++;
			}
		}
		if (this.bulk < BATCH_CONCURRENCY) {
			const messages = this.claim("bulk", BULK_CLAIM);
			if (messages.length > 0) this.dispatchBulk(messages);
			claimed += messages.length;
		}
		return produced > 0 || claimed > 0;
	}

	private track(kind: "singles" | "bulk", run: () => Promise<void>): void {
		this[kind]++;
		const job = run()
			.catch((error) => console.error("dispatch job failed:", error))
			.finally(() => {
				this[kind]--;
				this.inFlight.delete(job);
			});
		this.inFlight.add(job);
	}

	private async guarded(message: MessageRow, run: () => Promise<void>): Promise<void> {
		try {
			await run();
		} catch (error) {
			console.error(`message ${message.id} crashed:`, error);
			// Mail that already went out has left `sending`, so this can only catch work that never started.
			const open = this.ctx.db.get(
				"SELECT 1 FROM attempts WHERE message_id = ? AND finished_at IS NULL",
				message.id,
			);
			if (!open) this.requeue(message, MINUTE, "내부 오류로 다시 시도합니다");
		}
	}

	/** One UPDATE under SQLite's write lock, so two workers can never hold the same row. */
	private claim(lane: "transactional" | "bulk", limit: number): MessageRow[] {
		const now = this.ctx.now();
		const rows = this.ctx.db.all<MessageRow & { seq: number }>(
			`UPDATE messages SET status = 'sending', worker_id = ?, lease_until = ?
			 WHERE id IN (
				SELECT m.id FROM messages m LEFT JOIN campaigns c ON c.id = m.campaign_id
				WHERE m.status = 'queued' AND m.send_at <= ? AND (m.campaign_id IS NULL OR c.status = 'running')
					AND ${lane === "transactional" ? "m.stream = 'transactional'" : "m.stream != 'transactional'"}
					AND (m.campaign_id IS NULL OR m.campaign_id NOT IN (SELECT value FROM json_each(?))
						OR EXISTS (SELECT 1 FROM attempts a WHERE a.message_id = m.id))
				ORDER BY m.priority DESC, m.send_at, m.rowid LIMIT ?
			 ) RETURNING *, rowid AS seq`,
			this.id,
			now + LEASE_MS,
			now,
			JSON.stringify(lane === "bulk" ? [...waitingCampaigns(this.ctx)] : []),
			limit,
		);
		// RETURNING comes back in no particular order.
		return rows.sort((a, b) => b.priority - a.priority || a.send_at - b.send_at || a.seq - b.seq);
	}

	/** Picks up mail whose worker disappeared. */
	recover(): void {
		const { ctx } = this;
		// Members of an unfinished batch are settled together by `resumeBatch`.
		const lost = ctx.db.all<MessageRow>(
			`SELECT * FROM messages WHERE status = 'sending' AND lease_until < ?
			 AND (batch_id IS NULL OR batch_id NOT IN (SELECT id FROM batches))`,
			ctx.now(),
		);
		for (const message of lost) {
			ctx.db.tx(() => {
				const open = ctx.db.get<{ id: string; connection_id: string; started_at: number }>(
					"SELECT id, connection_id, started_at FROM attempts WHERE message_id = ? AND finished_at IS NULL ORDER BY started_at DESC, rowid DESC LIMIT 1",
					message.id,
				);
				if (!open) {
					this.requeue(message, 0, null);
					return;
				}
				this.finishAttempt(open.id, "unknown", "interrupted", "발송 도중 서버가 멈췄습니다");
				const connection = ctx.db.get<ConnectionRow>(
					"SELECT * FROM connections WHERE id = ?",
					open.connection_id,
				);
				const error = new SendError("unknown", "발송 도중 서버가 멈춰 결과를 확인하지 못했습니다", {
					final: ctx.now() - open.started_at > KEY_LIFETIME_MS,
				});
				this.settleUnknown(message, connection, error);
			});
		}
	}

	/** Last checks before a mail may leave. Returns false when it was stopped or put back. */
	private clear(message: MessageRow): boolean {
		const { ctx } = this;
		const blocked = blockedReason(ctx, message.to_email, message.stream);
		if (blocked) {
			ctx.db.run(
				"UPDATE messages SET status = 'suppressed', error = ?, lease_until = NULL, closed_at = ? WHERE id = ?",
				blocked,
				ctx.now(),
				message.id,
			);
			endEnrollment(ctx, message, "suppressed", blocked);
			ctx.bus.emit("messages");
			return false;
		}
		if (message.pinned_connection_id) {
			const doubt = ctx.db.get<{ started_at: number }>(
				"SELECT started_at FROM attempts WHERE message_id = ? AND outcome = 'unknown' ORDER BY started_at LIMIT 1",
				message.id,
			);
			if (doubt && ctx.now() - doubt.started_at > KEY_LIFETIME_MS) {
				this.settleUnknown(
					message,
					null,
					new SendError("unknown", "중복 방지 기간이 지나 다시 보내지 않았습니다", { final: true }),
				);
				return false;
			}
		}
		if (message.campaign_id) {
			const campaign = ctx.db.get<{ send_window: string }>(
				"SELECT send_window FROM campaigns WHERE id = ?",
				message.campaign_id,
			);
			const opens = campaign
				? nextOpen(ctx.now(), JSON.parse(campaign.send_window) as SendWindow)
				: ctx.now();
			if (opens > ctx.now()) {
				this.requeue(message, opens - ctx.now(), "발송 시간이 되면 보냅니다");
				return false;
			}
		}
		return true;
	}

	private plan(message: MessageRow, refused: Set<string>) {
		const { ctx } = this;
		const sticky = message.enrollment_id
			? ctx.db.get<{ connection_id: string | null }>(
					"SELECT connection_id FROM enrollments WHERE id = ?",
					message.enrollment_id,
				)
			: null;
		return planRoute(
			ctx,
			{
				seed: message.id,
				stream: message.stream,
				tags: JSON.parse(message.tags),
				to: message.to_email,
				senderId: message.sender_id,
				campaignId: message.campaign_id,
			},
			{ exclude: refused, sticky: sticky?.connection_id, pinned: message.pinned_connection_id },
		);
	}

	private async process(
		message: MessageRow,
		refused = new Set<string>(),
		failure: SendError | null = null,
	): Promise<void> {
		const { ctx } = this;
		if (!this.clear(message)) return;
		let lastError = failure;
		for (;;) {
			const plan = this.plan(message, refused);
			const connection = plan.rows[0];
			if (!connection) {
				if (lastError) this.retryLater(message, lastError);
				else this.hold(message, plan.trace);
				return;
			}
			const wait = this.gate.take(connection.id, connection.rate_per_sec, ctx.now(), MAX_NAP_MS);
			if (wait > MAX_NAP_MS) {
				this.requeue(message, wait, null);
				return;
			}
			if (wait > 0) await Bun.sleep(wait);

			const error = await this.attempt(message, connection, plan.trace);
			if (!error) return;
			lastError = error;
			refused.add(connection.id);
		}
	}

	// ── Batches ──────────────────────────────────────────────────────────────

	/** Splits claimed bulk mail by the connection that will carry it, then into batches or paced singles. */
	private dispatchBulk(messages: MessageRow[]): void {
		const groups = new Map<
			string,
			{ connection: ConnectionRow; trace: RouteTrace; items: MessageRow[] }
		>();
		this.ctx.db.tx(() => {
			for (const message of messages) {
				if (!this.clear(message)) continue;
				const plan = this.plan(message, new Set());
				const connection = plan.rows[0];
				if (!connection) {
					this.hold(message, plan.trace);
					continue;
				}
				// One sender per batch, so an unverified domain never takes other senders down with it.
				const key = `${connection.id}:${message.sender_id}`;
				const group = groups.get(key) ?? { connection, trace: plan.trace, items: [] };
				group.items.push(message);
				groups.set(key, group);
			}
		});
		for (const { connection, trace, items } of groups.values()) {
			const adapter = getAdapter(connection.provider);
			const batchable = adapter.sendBatch
				? items.filter((m) => !m.attachments && !m.pinned_connection_id)
				: [];
			if (batchable.length > 1) {
				for (let i = 0; i < batchable.length; i += adapter.batchSize) {
					const chunk = batchable.slice(i, i + adapter.batchSize);
					this.track("bulk", () => this.sendBatch(connection, chunk, trace));
				}
			}
			const singles = batchable.length > 1 ? items.filter((m) => !batchable.includes(m)) : items;
			// Only what fits in the next moment starts now; the rest returns to the queue at its own slot.
			const now = Math.max(1, Math.floor(connection.rate_per_sec * (MAX_NAP_MS / SECOND)));
			singles.forEach((message, index) => {
				if (index < Math.min(now, CONCURRENCY))
					this.track("singles", () => this.guarded(message, () => this.process(message)));
				else this.requeue(message, (index / connection.rate_per_sec) * SECOND, null);
			});
		}
	}

	private async sendBatch(
		connection: ConnectionRow,
		messages: MessageRow[],
		trace: RouteTrace,
	): Promise<void> {
		const { ctx } = this;
		// Batches queue for a slot instead of returning: there are at most a handful of them.
		const wait = this.gate.take(connection.id, connection.rate_per_sec, ctx.now(), MINUTE);
		if (wait > MINUTE) {
			for (const message of messages) this.requeue(message, wait, null);
			return;
		}
		if (wait > 0) await Bun.sleep(wait);

		const scope = `connection:${connection.id}`;
		const limit = effectiveLimit(
			ctx,
			connection.daily_limit,
			connection.warmup ? JSON.parse(connection.warmup) : null,
		);
		const batchId = newId("bat", ctx.now());
		const batch = ctx.db.tx((): BatchRow | null => {
			const granted = reserveMany(ctx, scope, messages.length, limit);
			for (const message of messages.slice(granted)) this.requeue(message, 0, null);
			const members: MessageRow[] = [];
			for (const message of messages.slice(0, granted)) {
				const held = ctx.db.run(
					`UPDATE messages SET connection_id = ?, batch_id = ?, attempts = attempts + 1, hold_reason = NULL, lease_until = ?
					 WHERE id = ? AND status = 'sending' AND worker_id = ?`,
					connection.id,
					batchId,
					ctx.now() + LEASE_MS,
					message.id,
					this.id,
				);
				if (!held) continue;
				message.attempts++;
				members.push(message);
				ctx.db.run(
					"INSERT INTO attempts (id, message_id, connection_id, started_at, trace) VALUES (?, ?, ?, ?, ?)",
					newId("att", ctx.now()),
					message.id,
					connection.id,
					ctx.now(),
					JSON.stringify(trace),
				);
			}
			release(ctx, scope, granted - members.length);
			if (members.length === 0) return null;
			const row: BatchRow = {
				id: batchId,
				connection_id: connection.id,
				message_ids: JSON.stringify(members.map((m) => m.id)),
				attempts: 1,
				started_at: ctx.now(),
				// If this process dies, another one picks the batch up once this passes.
				retry_at: ctx.now() + LEASE_MS,
			};
			ctx.db.run(
				"INSERT INTO batches (id, connection_id, message_ids, attempts, started_at, retry_at) VALUES (?, ?, ?, ?, ?, ?)",
				row.id,
				row.connection_id,
				row.message_ids,
				row.attempts,
				row.started_at,
				row.retry_at,
			);
			return row;
		});
		if (batch) await this.deliverBatch(batch, connection, trace);
	}

	private dueBatches(): BatchRow[] {
		const now = this.ctx.now();
		return this.ctx.db.all<BatchRow>(
			"UPDATE batches SET attempts = attempts + 1, retry_at = ? WHERE id IN (SELECT id FROM batches WHERE retry_at <= ? LIMIT ?) RETURNING *",
			now + LEASE_MS,
			now,
			BATCH_CONCURRENCY,
		);
	}

	/** Repeats a batch whose result never arrived: same mails, same order, same key. */
	private async resumeBatch(batch: BatchRow): Promise<void> {
		const { ctx } = this;
		const connection = ctx.db.get<ConnectionRow>(
			"SELECT * FROM connections WHERE id = ?",
			batch.connection_id,
		);
		const expired = ctx.now() - batch.started_at > KEY_LIFETIME_MS;
		if (!connection || expired || batch.attempts > MAX_ATTEMPTS) {
			this.closeBatch(batch, (message, attemptId) => {
				if (attemptId)
					this.finishAttempt(attemptId, "unknown", "unresolved", "결과를 확인하지 못했습니다");
				this.settleUnknown(
					message,
					null,
					new SendError("unknown", "여러 번 확인했지만 발송 여부를 알 수 없습니다", {
						final: true,
					}),
				);
			});
			return;
		}
		ctx.db.run(
			"UPDATE messages SET worker_id = ? WHERE batch_id = ? AND status = 'sending'",
			this.id,
			batch.id,
		);
		const wait = this.gate.take(connection.id, connection.rate_per_sec, ctx.now(), MINUTE);
		if (wait > MINUTE) return;
		if (wait > 0) await Bun.sleep(wait);
		await this.deliverBatch(batch, connection, null);
	}

	private async deliverBatch(
		batch: BatchRow,
		connection: ConnectionRow,
		trace: RouteTrace | null,
	): Promise<void> {
		const { ctx } = this;
		const adapter = getAdapter(connection.provider);
		const messages = this.batchMembers(batch);
		const scope = `connection:${connection.id}`;
		try {
			if (!adapter.sendBatch) throw new SendError("message", "배치 발송을 지원하지 않습니다");
			const results = await adapter.sendBatch(
				messages.map(toOutbound),
				batch.id,
				credentials(ctx, connection),
				adapterContext(ctx, connection.id, (event, delay) =>
					this.simulate(connection.id, event, delay),
				),
			);
			this.closeBatch(batch, (message, attemptId, index) => {
				if (attemptId) this.finishAttempt(attemptId, "accepted", null, null);
				this.accepted(message, connection, results[index]);
			});
			recordSuccess(ctx, connection);
			ctx.bus.emit("messages");
		} catch (cause) {
			const error =
				cause instanceof SendError
					? cause
					: new SendError("unknown", (cause as Error).message ?? String(cause));
			recordFailure(ctx, connection, error, nextLocalMidnight(ctx));

			if (error.kind === "unknown" && !error.final) {
				const delay = error.retryAfterMs ?? backoff(batch.attempts);
				ctx.db.tx(() => {
					ctx.db.run(
						"UPDATE batches SET retry_at = ? WHERE id = ?",
						Math.round(ctx.now() + delay),
						batch.id,
					);
					ctx.db.run(
						"UPDATE messages SET lease_until = ? WHERE batch_id = ? AND status = 'sending'",
						Math.round(ctx.now() + delay + LEASE_MS),
						batch.id,
					);
				});
				return;
			}

			const kind = error.kind;
			const rejected = kind === "message" || kind === "recipient";
			const split = rejected && messages.length > 1;
			this.closeBatch(batch, (message, attemptId) => {
				if (attemptId)
					this.finishAttempt(attemptId, split ? "split" : kind, error.code, error.message);
				if (kind === "unknown") this.settleUnknown(message, connection, error);
				else if (rejected && !split) this.fail(message, error);
				else if (split || kind === "rate_limited") {
					ctx.db.run("UPDATE messages SET attempts = attempts - 1 WHERE id = ?", message.id);
					if (kind === "rate_limited")
						this.requeue(message, Math.max(500, error.retryAfterMs ?? 2000), null);
				}
			});
			if (kind !== "unknown") release(ctx, scope, messages.length);
			if (split) {
				// One bad mail rejects all of them. Halving finds it in a few requests and lets the rest through.
				const middle = Math.ceil(messages.length / 2);
				const empty: RouteTrace = trace ?? this.plan(messages[0], new Set()).trace;
				for (const message of messages) message.attempts--;
				await Promise.all([
					this.sendBatch(connection, messages.slice(0, middle), empty),
					this.sendBatch(connection, messages.slice(middle), empty),
				]);
			} else if (!rejected && kind !== "unknown" && kind !== "rate_limited") {
				for (const message of messages)
					await this.guarded(message, () => this.process(message, new Set([connection.id]), error));
			}
		}
	}

	private batchMembers(batch: BatchRow): MessageRow[] {
		const rows = this.ctx.db.all<MessageRow>(
			"SELECT * FROM messages WHERE id IN (SELECT value FROM json_each(?))",
			batch.message_ids,
		);
		const byId = new Map(rows.map((row) => [row.id, row]));
		return (JSON.parse(batch.message_ids) as string[])
			.map((id) => byId.get(id))
			.filter((row): row is MessageRow => row !== undefined);
	}

	/** Settles every member and forgets the batch in one transaction, so a crash can't leave half of it done. */
	private closeBatch(
		batch: BatchRow,
		settle: (message: MessageRow, attemptId: string | null, index: number) => void,
	): void {
		const { ctx } = this;
		ctx.db.tx(() => {
			this.batchMembers(batch).forEach((message, index) => {
				const attempt = ctx.db.get<{ id: string }>(
					"SELECT id FROM attempts WHERE message_id = ? AND finished_at IS NULL ORDER BY started_at DESC, rowid DESC LIMIT 1",
					message.id,
				);
				settle(message, attempt?.id ?? null, index);
			});
			ctx.db.run("DELETE FROM batches WHERE id = ?", batch.id);
		});
	}

	private accepted(message: MessageRow, connection: ConnectionRow, result: SendResult): void {
		const { ctx } = this;
		const sentAt = ctx.now();
		ctx.db.run(
			`UPDATE messages SET provider_message_id = ?, rfc_message_id = COALESCE(rfc_message_id, ?), sent_at = COALESCE(sent_at, ?),
				error = NULL, lease_until = NULL WHERE id = ?`,
			result.providerMessageId,
			result.rfcMessageId,
			sentAt,
			message.id,
		);
		advanceStatus(ctx, message.id, "sent");
		if (message.sender_id) reserve(ctx, `sender:${message.sender_id}`, null);
		onSequenceSent(ctx, { ...message, connection_id: connection.id }, sentAt);
	}

	// ── Single sends ─────────────────────────────────────────────────────────

	/** Returns null when the message is settled, or the error when another connection may try. */
	private async attempt(
		message: MessageRow,
		connection: ConnectionRow,
		trace: RouteTrace,
	): Promise<SendError | null> {
		const { ctx } = this;
		const scope = `connection:${connection.id}`;
		const limit = effectiveLimit(
			ctx,
			connection.daily_limit,
			connection.warmup ? JSON.parse(connection.warmup) : null,
		);
		if (!reserve(ctx, scope, limit)) return new SendError("quota", "오늘 한도를 모두 썼습니다");

		const attemptId = newId("att", ctx.now());
		const owned = ctx.db.tx(() => {
			// A lease taken over by another worker means this copy must not be sent.
			const held = ctx.db.run(
				"UPDATE messages SET connection_id = ?, attempts = attempts + 1, hold_reason = NULL, lease_until = ? WHERE id = ? AND status = 'sending' AND worker_id = ?",
				connection.id,
				ctx.now() + LEASE_MS,
				message.id,
				this.id,
			);
			if (!held) return false;
			ctx.db.run(
				"INSERT INTO attempts (id, message_id, connection_id, started_at, trace) VALUES (?, ?, ?, ?, ?)",
				attemptId,
				message.id,
				connection.id,
				ctx.now(),
				JSON.stringify(trace),
			);
			return true;
		});
		if (!owned) {
			release(ctx, scope);
			return null;
		}
		message.attempts++;

		const adapter = getAdapter(connection.provider);
		try {
			const result = await adapter.send(
				toOutbound(message),
				credentials(ctx, connection),
				adapterContext(ctx, connection.id, (event, delay) =>
					this.simulate(connection.id, event, delay),
				),
			);
			ctx.db.tx(() => {
				this.finishAttempt(attemptId, "accepted", null, null);
				this.accepted(message, connection, result);
				recordSuccess(ctx, connection);
			});
			ctx.bus.emit("messages");
			return null;
		} catch (cause) {
			const error =
				cause instanceof SendError
					? cause
					: new SendError("unknown", (cause as Error).message ?? String(cause));
			return this.refuse(message, connection, attemptId, scope, error);
		}
	}

	private refuse(
		message: MessageRow,
		connection: ConnectionRow,
		attemptId: string,
		scope: string,
		error: SendError,
	): SendError | null {
		const { ctx } = this;
		return ctx.db.tx(() => {
			this.finishAttempt(attemptId, error.kind, error.code, error.message);
			// An unknown outcome may have been accepted, so it keeps counting against the cap.
			if (error.kind !== "unknown") release(ctx, scope);
			recordFailure(ctx, connection, error, nextLocalMidnight(ctx));

			switch (error.kind) {
				case "recipient":
					if (error.hardBounce) {
						applyEvent(ctx, connection.id, {
							type: "bounced",
							dedupeId: `${message.id}:refused`,
							at: ctx.now(),
							mailoId: message.id,
							detail: error.message,
						});
					} else this.fail(message, error);
					return null;
				case "message":
					this.fail(message, error);
					return null;
				case "unknown":
					this.settleUnknown(message, connection, error);
					return null;
				case "rate_limited":
					// Waiting beats spilling over: moving a warm conversation to another IP costs more than seconds.
					message.attempts--;
					ctx.db.run("UPDATE messages SET attempts = attempts - 1 WHERE id = ?", message.id);
					if ((error.retryAfterMs ?? 0) <= MINUTE) {
						this.requeue(message, Math.max(500, error.retryAfterMs ?? 2000), null);
						return null;
					}
					return error;
				default:
					return error;
			}
		});
	}

	/** Retry only where the vendor drops duplicates for us; otherwise a person has to decide. */
	private settleUnknown(
		message: MessageRow,
		connection: ConnectionRow | null,
		error: SendError,
	): void {
		const { ctx } = this;
		const reason = error.message;
		const canAsk =
			connection && hasAdapter(connection.provider) && getAdapter(connection.provider).idempotent;
		if (canAsk && !error.final && message.attempts < MAX_ATTEMPTS) {
			ctx.db.run(
				"UPDATE messages SET pinned_connection_id = ? WHERE id = ?",
				connection.id,
				message.id,
			);
			this.requeue(message, error.retryAfterMs ?? backoff(message.attempts), null);
			return;
		}
		ctx.db.run(
			"UPDATE messages SET status = 'uncertain', error = ?, lease_until = NULL, closed_at = ? WHERE id = ? AND status = 'sending'",
			reason,
			ctx.now(),
			message.id,
		);
		endEnrollment(ctx, message, "failed", reason);
		ctx.bus.emit("messages");
	}

	private retryLater(message: MessageRow, error: SendError): void {
		if (message.attempts >= MAX_ATTEMPTS) {
			this.fail(message, error);
			return;
		}
		this.requeue(
			message,
			backoff(message.attempts),
			`${error.message.slice(0, 200)} — 다시 시도합니다`,
		);
	}

	/** No route right now. Nothing is lost: the mail waits until a cap resets or the operator fixes the setup. */
	private hold(message: MessageRow, trace: RouteTrace): void {
		const { ctx } = this;
		if (message.stream === "transactional" && ctx.now() - message.created_at > 72 * HOUR) {
			this.fail(message, new SendError("message", "72시간 동안 보낼 경로가 없어 만료되었습니다"));
			return;
		}
		const reason = trace.excluded.length
			? trace.excluded.map((item) => `${item.name}: ${item.reason}`).join(" · ")
			: "연결된 발송 서비스가 없습니다";
		const delay = trace.retryAt ? Math.max(SECOND, trace.retryAt - ctx.now()) : HOLD_RETRY_MS;
		// Re-check at least every ten minutes so a fix in settings takes effect without a restart.
		this.requeue(message, Math.min(delay, 10 * MINUTE), reason);
	}

	private fail(message: MessageRow, error: SendError): void {
		const { ctx } = this;
		ctx.db.run(
			"UPDATE messages SET status = 'failed', error = ?, hold_reason = NULL, lease_until = NULL, closed_at = ? WHERE id = ? AND status = 'sending'",
			error.message.slice(0, 500),
			ctx.now(),
			message.id,
		);
		endEnrollment(ctx, message, "failed", error.message);
		ctx.bus.emit("messages");
	}

	private requeue(message: MessageRow, delay: number, holdReason: string | null): void {
		this.ctx.db.run(
			`UPDATE messages SET status = 'queued', send_at = ?, hold_reason = ?, worker_id = NULL, lease_until = NULL, batch_id = NULL
			 WHERE id = ? AND status = 'sending'`,
			Math.round(this.ctx.now() + delay),
			holdReason,
			message.id,
		);
		this.ctx.bus.emit("messages");
	}

	private finishAttempt(
		id: string,
		outcome: string,
		code: string | null,
		error: string | null,
	): void {
		this.ctx.db.run(
			"UPDATE attempts SET finished_at = ?, outcome = ?, code = ?, error = ? WHERE id = ?",
			this.ctx.now(),
			outcome,
			code,
			error?.slice(0, 1000),
			id,
		);
	}

	private simulate(
		connectionId: string,
		event: Parameters<typeof applyEvent>[2],
		delay: number,
	): void {
		const timer = setTimeout(() => {
			this.simulations.delete(timer);
			applyEvent(this.ctx, connectionId, { ...event, at: this.ctx.now() });
		}, delay);
		this.simulations.add(timer);
	}
}

function backoff(attempt: number): number {
	const base = Math.min(HOUR, 30 * SECOND * 2 ** Math.max(0, attempt - 1));
	return base * (0.8 + Math.random() * 0.4);
}

function toOutbound(message: MessageRow): OutboundMessage {
	return {
		id: message.id,
		idempotencyKey: message.idempotency_key,
		from: { email: message.from_email, name: message.from_name ?? undefined },
		to: { email: message.to_email, name: message.to_name ?? undefined },
		replyTo: message.reply_to,
		subject: message.subject,
		html: message.html,
		text: message.text,
		headers: JSON.parse(message.headers),
		stream: message.stream as Stream,
		tags: JSON.parse(message.tags),
		attachments: message.attachments ? JSON.parse(message.attachments) : [],
	};
}
