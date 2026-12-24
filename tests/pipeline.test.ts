import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	getCampaign,
	launchCampaign,
	pauseCampaign,
	preflight,
	resumeCampaign,
	saveCampaign,
	setSpacing,
} from "../src/core/campaigns";
import { updateConnection } from "../src/core/connections";
import { upsertContact } from "../src/core/contacts";
import type { Ctx } from "../src/core/ctx";
import { Dispatcher } from "../src/core/dispatcher";
import { applyEvent } from "../src/core/events";
import { getMessage, listMessages, sendDirect } from "../src/core/messages";
import { recordInbound } from "../src/core/replies";
import { planRoute, saveRoute } from "../src/core/router";
import { runSequencer } from "../src/core/sequencer";
import { saveSettings } from "../src/core/settings";
import { blockedReason, suppress } from "../src/core/suppressions";
import { Db } from "../src/db";
import { DAY, HOUR, MINUTE } from "../src/shared/time";
import type { CampaignInput, Step } from "../src/shared/types";
import {
	ALL,
	ANYTIME,
	NO_PACING,
	type Recorded,
	addSender,
	createClock,
	mockFetch,
	reply,
	resendConnection,
	sandboxConnection,
	testCtx,
	workspace,
} from "./helpers";

const step = (subject: string, extra: Partial<Step> = {}): Step => ({
	id: "",
	delayMinutes: 0,
	condition: "always",
	sameThread: false,
	variants: [{ id: "", subject, body: "안녕하세요 {name|고객님}", format: "text", weight: 1 }],
	...extra,
});

function campaign(ctx: Ctx, senderIds: string[], extra: Partial<CampaignInput> = {}) {
	return saveCampaign(ctx, {
		name: "테스트",
		stream: "marketing",
		senderIds,
		audience: { tags: ["list"], excludeTags: [], skipBusy: false, quietDays: 0 },
		window: ANYTIME,
		pacing: NO_PACING,
		tracking: { opens: false, clicks: false },
		guard: { enabled: true, maxBounceRate: 4, maxComplaintRate: 0.1, minSample: 10 },
		adLabel: false,
		stopOnReply: true,
		startAt: null,
		steps: [step("첫 메일")],
		...extra,
	});
}

function people(ctx: Ctx, count: number, name = (i: number) => `user${i}@example.com`) {
	for (let i = 0; i < count; i++)
		upsertContact(ctx, { email: name(i), firstName: `이름${i}`, tags: ["list"] }, "test");
}

const statuses = (ctx: Ctx) =>
	Object.fromEntries(
		ctx.db
			.all<{ status: string; n: number }>(
				"SELECT status, COUNT(*) AS n FROM messages GROUP BY status",
			)
			.map((r) => [r.status, r.n]),
	);

/** Behaves like the documented batch endpoint: atomic, idempotent by key, 409 when a key's body changes. */
function fakeResend(
	options: {
		reject?: (to: string) => boolean;
		before?: (call: Recorded, index: number) => Response | Promise<Response> | null;
	} = {},
) {
	const delivered: string[] = [];
	const keys = new Map<string, { body: string; response: unknown }>();
	const mock = mockFetch(async (call, index) => {
		const early = await options.before?.(call, index);
		if (early) return early;
		const key = call.headers.get("idempotency-key") ?? "";
		const seen = keys.get(key);
		if (seen)
			return seen.body === call.body
				? reply(200, seen.response)
				: reply(409, { name: "invalid_idempotent_request", message: "different" });
		const items = Array.isArray(call.json) ? call.json : [call.json];
		if (items.some((item) => options.reject?.(item.to[0])))
			return reply(422, { name: "validation_error", message: "Invalid `to` field" });
		delivered.push(...items.map((item) => item.to[0]));
		const ids = items.map((_, i) => ({ id: `${key}-${i}` }));
		const response = Array.isArray(call.json) ? { data: ids } : ids[0];
		keys.set(key, { body: call.body, response });
		return reply(200, response);
	});
	return { ...mock, delivered, keys };
}

describe("batch sending", () => {
	test("250 people go out in three requests, once each", async () => {
		const vendor = fakeResend();
		const ctx = testCtx({ fetch: vendor.fetch });
		workspace(ctx);
		resendConnection(ctx);
		people(ctx, 250);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id]).id);
		await new Dispatcher(ctx).drain();
		expect(vendor.calls.map((c) => c.json.length)).toEqual([100, 100, 50]);
		expect(new Set(vendor.delivered).size).toBe(250);
		expect(statuses(ctx)).toEqual({ sent: 250 });
		expect(
			getCampaign(ctx, ctx.db.get<{ id: string }>("SELECT id FROM campaigns")?.id ?? "").status,
		).toBe("completed");
	});

	test("requests are spaced to five per second", async () => {
		const times: number[] = [];
		const vendor = fakeResend({
			before: () => {
				times.push(performance.now());
				return null;
			},
		});
		const ctx = testCtx({ fetch: vendor.fetch });
		workspace(ctx);
		resendConnection(ctx, { ratePerSec: 5 });
		people(ctx, 400);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id]).id);
		await new Dispatcher(ctx).drain();
		expect(times).toHaveLength(4);
		for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThan(170);
	});

	test("one bad address is isolated and everyone else still gets the mail", async () => {
		const vendor = fakeResend({ reject: (to) => to === "user37@example.com" });
		const ctx = testCtx({ fetch: vendor.fetch });
		workspace(ctx);
		resendConnection(ctx);
		people(ctx, 100);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id]).id);
		await new Dispatcher(ctx).drain();
		expect(statuses(ctx)).toEqual({ sent: 99, failed: 1 });
		expect(vendor.delivered).toHaveLength(99);
		expect(vendor.calls.length).toBeLessThan(16);
		expect(listMessages(ctx, { status: "failed", limit: 5, offset: 0 }).items[0].to).toBe(
			"user37@example.com",
		);
	});

	test("a lost response is retried with the same key and body, so nobody gets two", async () => {
		const clock = createClock();
		const vendor = fakeResend();
		let dropped = 0;
		const ctx = testCtx({
			clock,
			fetch: async (url, init) => {
				const response = await vendor.fetch(url, init);
				if (dropped++ === 0) throw Object.assign(new Error("closed"), { code: "ConnectionClosed" });
				return response;
			},
		});
		workspace(ctx);
		resendConnection(ctx);
		people(ctx, 60);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id]).id);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		expect(statuses(ctx)).toEqual({ sending: 60 });
		clock.advance(2 * MINUTE);
		await worker.drain();
		expect(statuses(ctx)).toEqual({ sent: 60 });
		expect(vendor.delivered).toHaveLength(60);
		expect(vendor.calls[0].headers.get("idempotency-key")).toBe(
			vendor.calls[1].headers.get("idempotency-key") as string,
		);
		expect(ctx.db.all("SELECT * FROM batches")).toHaveLength(0);
	});

	test("a server crash mid-batch is resolved by the next process without duplicates", async () => {
		const clock = createClock();
		const vendor = fakeResend();
		const ctx = testCtx({
			clock,
			fetch: async (url, init) => {
				await vendor.fetch(url, init);
				return new Promise<Response>(() => {});
			},
		});
		workspace(ctx);
		resendConnection(ctx);
		people(ctx, 40);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id]).id);
		void new Dispatcher(ctx).drain();
		await Bun.sleep(50);
		expect(vendor.delivered).toHaveLength(40);

		// Same file, new process: the first worker never hears back.
		const next = testCtx({
			clock,
			dataDir: ctx.config.dataDir,
			fetch: vendor.fetch,
			db: new Db(join(ctx.config.dataDir, "mailo.db")),
		});
		clock.advance(HOUR);
		await new Dispatcher(next).drain();
		expect(statuses(next)).toEqual({ sent: 40 });
		expect(vendor.delivered).toHaveLength(40);
	});

	test("past the 24 hour key lifetime it asks a person instead of guessing", async () => {
		const clock = createClock();
		const ctx = testCtx({
			clock,
			fetch: async () =>
				Promise.reject(Object.assign(new Error("x"), { code: "ConnectionClosed" })),
		});
		workspace(ctx);
		resendConnection(ctx);
		people(ctx, 5);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id]).id);
		await new Dispatcher(ctx).drain();
		clock.advance(25 * HOUR);
		await new Dispatcher(ctx).drain();
		expect(statuses(ctx)).toEqual({ uncertain: 5 });
	});

	test("rate limiting puts the batch back without using up attempts", async () => {
		const clock = createClock();
		const vendor = fakeResend({
			before: (_c, i) =>
				i === 0
					? reply(429, { name: "rate_limit_exceeded", message: "slow" }, { "retry-after": "2" })
					: null,
		});
		const ctx = testCtx({ clock, fetch: vendor.fetch });
		workspace(ctx);
		resendConnection(ctx);
		people(ctx, 20);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id]).id);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		expect(statuses(ctx)).toEqual({ queued: 20 });
		expect(ctx.db.get<{ n: number }>("SELECT MAX(attempts) AS n FROM messages")?.n).toBe(0);
		clock.advance(5000);
		await worker.drain();
		expect(vendor.delivered).toHaveLength(20);
	});

	test("the daily cap holds the rest for tomorrow", async () => {
		const clock = createClock();
		const vendor = fakeResend();
		const ctx = testCtx({ clock, fetch: vendor.fetch });
		workspace(ctx);
		resendConnection(ctx, { dailyLimit: 100 });
		people(ctx, 130);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id]).id);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		expect(statuses(ctx)).toEqual({ sent: 100, queued: 30 });
		expect(
			listMessages(ctx, { status: "held", limit: 1, offset: 0 }).items[0].holdReason,
		).toContain("한도");
		clock.advance(DAY);
		await worker.drain();
		expect(statuses(ctx)).toEqual({ sent: 130 });
	});

	test("an exhausted vendor quota pauses the connection and loses nothing", async () => {
		const vendor = fakeResend({
			before: () => reply(429, { name: "daily_quota_exceeded", message: "Daily quota" }),
		});
		const ctx = testCtx({ clock: createClock(), fetch: vendor.fetch });
		workspace(ctx);
		resendConnection(ctx);
		people(ctx, 30);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id]).id);
		await new Dispatcher(ctx).drain();
		expect(vendor.calls).toHaveLength(1);
		expect(statuses(ctx)).toEqual({ queued: 30 });
	});

	test("someone who opts out while queued is dropped from the batch", async () => {
		const clock = createClock();
		const vendor = fakeResend({
			before: (_c, i) =>
				i === 0 ? reply(429, { name: "rate_limit_exceeded", message: "slow" }) : null,
		});
		const ctx = testCtx({ clock, fetch: vendor.fetch });
		workspace(ctx);
		resendConnection(ctx);
		people(ctx, 10);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id]).id);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		suppress(ctx, "user3@example.com", "unsubscribe", "test");
		clock.advance(MINUTE);
		await worker.drain();
		expect(vendor.delivered).not.toContain("user3@example.com");
		expect(statuses(ctx)).toEqual({ sent: 9, suppressed: 1 });
	});
});

describe("single sends", () => {
	test("two workers never send the same mail twice", async () => {
		const sent: string[] = [];
		const fetch = async (_url: string, init?: RequestInit) => {
			sent.push(JSON.parse(String(init?.body)).To);
			await Bun.sleep(1);
			return reply(200, { ErrorCode: 0, MessageID: `pm${sent.length}` });
		};
		const ctx = testCtx({ fetch });
		const other = testCtx({
			fetch,
			dataDir: ctx.config.dataDir,
			db: new Db(join(ctx.config.dataDir, "mailo.db")),
		});
		const { createConnection } = await import("../src/core/connections");
		createConnection(ctx, {
			provider: "postmark",
			name: "PM",
			values: { server_token: "x" },
			ratePerSec: 1000,
		});
		const sender = addSender(ctx);
		for (let i = 0; i < 150; i++)
			sendDirect(ctx, { from: sender.id, to: [`u${i}@example.com`], subject: "s", body: "b" });
		await Promise.all([new Dispatcher(ctx).drain(), new Dispatcher(other).drain()]);
		expect(sent).toHaveLength(150);
		expect(new Set(sent).size).toBe(150);
	});

	test("an unknown outcome on a vendor without idempotency is parked, not repeated", async () => {
		let calls = 0;
		const clock = createClock();
		const ctx = testCtx({
			clock,
			fetch: async () => {
				calls++;
				throw Object.assign(new Error("x"), { code: "ConnectionClosed" });
			},
		});
		const { createConnection } = await import("../src/core/connections");
		const connection = createConnection(ctx, {
			provider: "postmark",
			name: "PM",
			values: { server_token: "x" },
		});
		const [{ id }] = sendDirect(ctx, {
			from: addSender(ctx).id,
			to: ["a@example.com"],
			subject: "s",
			body: "b",
		});
		const worker = new Dispatcher(ctx);
		await worker.drain();
		clock.advance(DAY);
		await worker.drain();
		expect(calls).toBe(1);
		expect(getMessage(ctx, id).status).toBe("uncertain");
		applyEvent(ctx, connection.id, {
			type: "delivered",
			dedupeId: "late",
			at: clock.now,
			mailoId: id,
		});
		expect(getMessage(ctx, id).status).toBe("delivered");
	});

	test("fails over to the next connection when one refuses the key", async () => {
		const mock = mockFetch((call) =>
			call.url.includes("postmark")
				? reply(200, { ErrorCode: 0, MessageID: "pm" })
				: reply(401, { name: "validation_error", message: "API key is invalid" }),
		);
		const ctx = testCtx({ fetch: mock.fetch });
		const { createConnection } = await import("../src/core/connections");
		const first = resendConnection(ctx);
		const second = createConnection(ctx, {
			provider: "postmark",
			name: "PM",
			values: { server_token: "x" },
		});
		saveRoute(ctx, {
			name: "r",
			enabled: true,
			match: {},
			strategy: "priority",
			targets: [first, second].map((c) => ({ connectionId: c.id, weight: 1 })),
		});
		const [{ id }] = sendDirect(ctx, {
			from: addSender(ctx).id,
			to: ["a@example.com"],
			subject: "s",
			body: "b",
		});
		await new Dispatcher(ctx).drain();
		const detail = getMessage(ctx, id);
		expect(detail.status).toBe("sent");
		expect(detail.attempts.map((a) => a.outcome)).toEqual(["auth", "accepted"]);
		expect(
			ctx.db.get<{ cooldown_until: number | null }>(
				"SELECT cooldown_until FROM connections WHERE id = ?",
				first.id,
			)?.cooldown_until,
		).not.toBeNull();
	});

	test("API idempotency keys return the first message", () => {
		const ctx = testCtx();
		const sender = addSender(ctx);
		const send = () =>
			sendDirect(ctx, {
				from: sender.email,
				to: ["a@example.com"],
				subject: "s",
				body: "b",
				idempotencyKey: "order-1",
			});
		expect(send()[0].id).toBe(send()[0].id);
		expect(statuses(ctx)).toEqual({ queued: 1 });
	});
});

describe("routing", () => {
	test("a weighted split follows the weights and stays put for each message", () => {
		const ctx = testCtx();
		const a = sandboxConnection(ctx, "A");
		const b = sandboxConnection(ctx, "B");
		saveRoute(ctx, {
			name: "w",
			enabled: true,
			match: { streams: ["marketing"] },
			strategy: "weighted",
			targets: [
				{ connectionId: a.id, weight: 80 },
				{ connectionId: b.id, weight: 20 },
			],
		});
		const first = (seed: string) =>
			planRoute(ctx, {
				seed,
				stream: "marketing",
				tags: [],
				to: "x@y.com",
				senderId: null,
				campaignId: null,
			}).rows[0].id;
		const share =
			Array.from({ length: 2000 }, (_, i) => first(`m${i}`)).filter((id) => id === a.id).length /
			2000;
		expect(share).toBeGreaterThan(0.76);
		expect(share).toBeLessThan(0.84);
		expect(first("m1")).toBe(first("m1"));
	});

	test("the practice connection never stands in for a real service", () => {
		const ctx = testCtx();
		workspace(ctx);
		const resend = resendConnection(ctx);
		const sandbox = sandboxConnection(ctx);
		const plan = (senderId: string | null, stream: "marketing" | "cold" = "marketing") =>
			planRoute(ctx, {
				seed: "s",
				stream,
				tags: [],
				to: "a@b.com",
				senderId,
				campaignId: null,
			}).rows.map((row) => row.id);
		expect(plan(null)).toEqual([resend.id]);
		expect(plan(null, "cold")).toEqual([]);
		updateConnection(ctx, resend.id, { enabled: false });
		expect(plan(null)).toEqual([]);
		// A sender tied to the practice connection alone is a deliberate rehearsal.
		expect(plan(addSender(ctx, "practice@acme.com", { connectionIds: [sandbox.id] }).id)).toEqual([
			sandbox.id,
		]);
	});

	test("rules match on the recipient's mailbox provider and explain exclusions", () => {
		const ctx = testCtx();
		const naver = sandboxConnection(ctx, "네이버용");
		sandboxConnection(ctx, "기본");
		const off = sandboxConnection(ctx, "꺼짐", { enabled: false });
		saveRoute(ctx, {
			name: "네이버",
			enabled: true,
			match: { recipientProviders: ["naver"] },
			strategy: "priority",
			targets: [
				{ connectionId: off.id, weight: 1 },
				{ connectionId: naver.id, weight: 1 },
			],
		});
		const plan = (to: string) =>
			planRoute(ctx, { seed: "s", stream: "cold", tags: [], to, senderId: null, campaignId: null });
		expect(plan("kim@naver.com").trace).toMatchObject({
			routeName: "네이버",
			excluded: [{ name: "꺼짐" }],
		});
		expect(plan("kim@naver.com").rows.map((r) => r.id)).toEqual([naver.id]);
		expect(plan("kim@gmail.com").trace.routeName).toBe("기본 경로");
	});

	test("cold mail is refused by vendors whose terms ban it, until the operator vouches", () => {
		const ctx = testCtx();
		const connection = resendConnection(ctx);
		const plan = () =>
			planRoute(ctx, {
				seed: "s",
				stream: "cold",
				tags: [],
				to: "a@b.com",
				senderId: null,
				campaignId: null,
			}).rows.length;
		expect(plan()).toBe(0);
		expect(() => updateConnection(ctx, connection.id, { streams: ALL })).toThrow("약관");
		updateConnection(ctx, connection.id, { streams: ALL, policyAccepted: true });
		expect(plan()).toBe(1);
	});

	test("warm-up grows the daily cap", () => {
		const clock = createClock();
		const ctx = testCtx({ clock });
		const connection = sandboxConnection(ctx, "W", {
			dailyLimit: 1000,
			warmup: { enabled: true, startPerDay: 20, growth: 50 },
		});
		const limit = () => updateConnection(ctx, connection.id, {}).effectiveDailyLimit;
		expect(limit()).toBe(20);
		clock.advance(2 * DAY);
		expect(limit()).toBe(45);
		clock.advance(30 * DAY);
		expect(limit()).toBe(1000);
	});
});

describe("sequences", () => {
	function twoSteps(ctx: Ctx) {
		sandboxConnection(ctx);
		people(ctx, 3);
		return launchCampaign(
			ctx,
			campaign(ctx, [addSender(ctx).id], {
				stream: "cold",
				// The follow-up has no subject of its own: it carries on the first one.
				steps: [step("제안"), step("", { delayMinutes: 3 * 24 * 60, sameThread: true })],
			}).id,
		);
	}

	test("follows up in the same thread after the delay", async () => {
		const clock = createClock();
		const ctx = testCtx({ clock });
		workspace(ctx);
		twoSteps(ctx);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		expect(statuses(ctx)).toEqual({ sent: 3 });
		clock.advance(2 * DAY);
		await worker.drain();
		expect(statuses(ctx)).toEqual({ sent: 3 });
		clock.advance(DAY + MINUTE);
		await worker.drain();
		expect(statuses(ctx)).toEqual({ sent: 6 });
		const follow = listMessages(ctx, { limit: 1, offset: 0 }).items[0];
		const detail = getMessage(ctx, follow.id);
		expect(detail.subject).toBe("Re: 제안");
		expect(detail.headers["In-Reply-To"]).toMatch(/^<msg_.+@acme\.com>$/);
		await worker.stop();
	});

	test("a reply stops the sequence, an out-of-office notice doesn't", async () => {
		const clock = createClock();
		const ctx = testCtx({ clock });
		workspace(ctx);
		twoSteps(ctx);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		const rfc = (to: string) =>
			ctx.db.get<{ rfc_message_id: string }>(
				"SELECT rfc_message_id FROM messages WHERE to_email = ?",
				to,
			)?.rfc_message_id as string;
		const mail = { subject: "Re: 제안", text: "관심 있습니다", at: clock.now, auto: false };
		expect(
			recordInbound(ctx, {
				...mail,
				id: "r1",
				from: "assistant@example.com",
				references: [`<${rfc("user0@example.com")}>`],
			}),
		).toBe(true);
		expect(
			recordInbound(ctx, {
				...mail,
				id: "r1",
				from: "assistant@example.com",
				references: [`<${rfc("user0@example.com")}>`],
			}),
		).toBe(false);
		expect(
			recordInbound(ctx, {
				...mail,
				id: "r2",
				from: "user1@example.com",
				references: [],
				auto: true,
			}),
		).toBe(true);
		expect(
			recordInbound(ctx, { ...mail, id: "r3", from: "stranger@else.com", references: [] }),
		).toBe(false);
		clock.advance(4 * DAY);
		await worker.drain();
		expect(
			ctx.db
				.all<{ to_email: string }>(
					"SELECT to_email FROM messages WHERE subject LIKE 'Re:%' ORDER BY to_email",
				)
				.map((r) => r.to_email),
		).toEqual(["user1@example.com", "user2@example.com"]);
		await worker.stop();
	});

	test("without a public address people opt out by mail, and that mail is honoured", async () => {
		const clock = createClock();
		const ctx = testCtx({ clock });
		saveSettings(ctx, { company: "메일로", address: "서울시 중구 1" });
		twoSteps(ctx);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		const sent = getMessage(
			ctx,
			listMessages(ctx, { limit: 1, offset: 0, query: "user0" }).items[0].id,
		);
		const link = `mailto:hello@acme.com?subject=${encodeURIComponent("수신거부")}`;
		expect(sent.headers["List-Unsubscribe"]).toBe(`<${link}>`);
		expect(sent.headers["List-Unsubscribe-Post"]).toBeUndefined();
		expect(sent.html).toContain(link);

		const mail = { at: clock.now, auto: false, references: [] };
		recordInbound(ctx, {
			...mail,
			id: "o1",
			from: "user0@example.com",
			subject: "수신거부",
			text: "",
		});
		recordInbound(ctx, {
			...mail,
			id: "o2",
			from: "user1@example.com",
			subject: "Re: 제안",
			text: "Unsubscribe.\n\nOn Mon, Kim wrote:\n> hi",
		});
		recordInbound(ctx, {
			...mail,
			id: "o3",
			from: "user2@example.com",
			subject: "Re: 제안",
			text: "수신거부 링크가 안 열려요",
		});
		expect(
			["user0", "user1", "user2"].map(
				(u) => blockedReason(ctx, `${u}@example.com`, "marketing") !== null,
			),
		).toEqual([true, true, false]);
		await worker.stop();
	});

	const spaced = (seconds: number) => ({ dailyLimit: null, gapSeconds: seconds, jitterSeconds: 0 });

	test("a gap lets one mail go at a time", async () => {
		const clock = createClock();
		const ctx = testCtx({ clock });
		workspace(ctx);
		sandboxConnection(ctx);
		people(ctx, 4);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id], { pacing: spaced(60) }).id);
		const worker = new Dispatcher(ctx);
		const sentAfter = async (ms: number) => {
			clock.advance(ms);
			await worker.drain();
			return statuses(ctx).sent ?? 0;
		};
		expect(await sentAfter(0)).toBe(1);
		expect(await sentAfter(59_000)).toBe(1);
		expect(await sentAfter(1_000)).toBe(2);
		expect(await sentAfter(60_000)).toBe(3);
		expect(await sentAfter(60_000)).toBe(4);
		await worker.stop();
	});

	test("a blocked service doesn't turn spaced mail into a burst", async () => {
		const clock = createClock();
		const ctx = testCtx({ clock });
		workspace(ctx);
		const connection = sandboxConnection(ctx, "S", { dailyLimit: 1 });
		people(ctx, 10);
		launchCampaign(ctx, campaign(ctx, [addSender(ctx).id], { pacing: spaced(60) }).id);
		const worker = new Dispatcher(ctx);
		for (let i = 0; i < 8; i++) {
			await worker.drain();
			clock.advance(MINUTE);
		}
		expect(statuses(ctx)).toEqual({ sent: 1, queued: 1 });
		updateConnection(ctx, connection.id, { dailyLimit: null });
		clock.advance(DAY);
		await worker.drain();
		expect(statuses(ctx).sent).toBeLessThanOrEqual(3);
		await worker.stop();
	});

	test("the gap can change while the send is running", async () => {
		const clock = createClock();
		const ctx = testCtx({ clock });
		workspace(ctx);
		sandboxConnection(ctx);
		people(ctx, 6);
		const { id } = launchCampaign(
			ctx,
			campaign(ctx, [addSender(ctx).id], { pacing: spaced(3600) }).id,
		);
		const worker = new Dispatcher(ctx);
		const sentAfter = async (ms: number) => {
			clock.advance(ms);
			await worker.drain();
			return statuses(ctx).sent ?? 0;
		};
		expect(await sentAfter(0)).toBe(1);
		setSpacing(ctx, id, 60, 0);
		// Counted from the last mail, so the change itself never sends one early.
		expect(await sentAfter(59_000)).toBe(1);
		expect(await sentAfter(1_000)).toBe(2);
		setSpacing(ctx, id, 0, 0);
		expect(await sentAfter(0)).toBe(6);
		expect(() => setSpacing(ctx, id, 10, 0)).toThrow("이미 끝난");
		await worker.stop();
	});

	test("adding a gap takes back mail that was queued for a batch", async () => {
		const clock = createClock();
		const ctx = testCtx({ clock });
		workspace(ctx);
		sandboxConnection(ctx);
		people(ctx, 50);
		const { id } = launchCampaign(ctx, campaign(ctx, [addSender(ctx).id]).id);
		runSequencer(ctx);
		expect(statuses(ctx)).toEqual({ queued: 50 });
		setSpacing(ctx, id, 60, 0);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		expect(statuses(ctx)).toEqual({ sent: 1 });
		await worker.stop();
	});

	test("editing a paused campaign changes the copy and the pace of everything not sent yet", async () => {
		const clock = createClock();
		const ctx = testCtx({ clock });
		workspace(ctx);
		sandboxConnection(ctx);
		people(ctx, 30);
		const { id } = launchCampaign(
			ctx,
			campaign(ctx, [addSender(ctx).id], { pacing: { ...NO_PACING, dailyLimit: 30 } }).id,
		);
		runSequencer(ctx);
		expect(statuses(ctx)).toEqual({ queued: 30 });

		pauseCampaign(ctx, id);
		const live = getCampaign(ctx, id);
		live.steps[0].variants[0].body = "고친 본문";
		saveCampaign(ctx, { ...live, pacing: { ...spaced(10), dailyLimit: 30 } }, id);
		expect(statuses(ctx)).toEqual({});
		resumeCampaign(ctx, id);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		expect(statuses(ctx)).toEqual({ sent: 1 });
		for (let i = 0; i < 29; i++) {
			clock.advance(10_000);
			await worker.drain();
		}
		expect(statuses(ctx)).toEqual({ sent: 30 });
		const rows = ctx.db.all<{ to_email: string; text: string }>(
			"SELECT to_email, text FROM messages",
		);
		expect(new Set(rows.map((row) => row.to_email)).size).toBe(30);
		expect(rows.every((row) => row.text.startsWith("고친 본문"))).toBe(true);
		expect(getCampaign(ctx, id).status).toBe("completed");
		await worker.stop();
	});

	test("nothing leaves outside the sending window", async () => {
		const clock = createClock("2026-12-23T14:00:00Z"); // Wednesday 23:00 in Seoul
		const ctx = testCtx({ clock });
		workspace(ctx);
		sandboxConnection(ctx);
		people(ctx, 2);
		launchCampaign(
			ctx,
			campaign(ctx, [addSender(ctx).id], {
				window: { timezone: "Asia/Seoul", days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" },
			}).id,
		);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		expect(statuses(ctx)).toEqual({});
		clock.advance(10 * HOUR + MINUTE);
		await worker.drain();
		expect(statuses(ctx)).toEqual({ sent: 2 });
		await worker.stop();
	});

	test("a high bounce rate stops the campaign by itself", async () => {
		const ctx = testCtx();
		workspace(ctx);
		const connection = sandboxConnection(ctx);
		people(ctx, 20);
		const { id } = launchCampaign(
			ctx,
			campaign(ctx, [addSender(ctx).id], {
				steps: [step("하나"), step("둘", { delayMinutes: 1440 })],
			}).id,
		);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		for (const m of listMessages(ctx, { limit: 2, offset: 0 }).items) {
			applyEvent(ctx, connection.id, {
				type: "bounced",
				dedupeId: `b-${m.id}`,
				at: ctx.now(),
				mailoId: m.id,
				detail: "550",
			});
			expect(blockedReason(ctx, m.to, "transactional")).not.toBeNull();
		}
		expect(getCampaign(ctx, id)).toMatchObject({
			status: "paused",
			pauseReason: expect.stringContaining("반송률"),
		});
		await worker.stop();
	});

	test("late events never move a message backwards", () => {
		const ctx = testCtx();
		const connection = sandboxConnection(ctx);
		const [{ id }] = sendDirect(ctx, {
			from: addSender(ctx).id,
			to: ["a@example.com"],
			subject: "s",
			body: "b",
		});
		const apply = (type: "bounced" | "delivered") =>
			applyEvent(ctx, connection.id, {
				type,
				dedupeId: `${id}${type}`,
				at: ctx.now(),
				mailoId: id,
			});
		expect(apply("bounced")).toBe(true);
		expect(apply("delivered")).toBe(true);
		expect(apply("delivered")).toBe(false);
		expect(getMessage(ctx, id).status).toBe("bounced");
	});
});

test("launch is blocked until the legal and routing basics exist", () => {
	const ctx = testCtx();
	resendConnection(ctx);
	people(ctx, 1);
	const draft = campaign(ctx, [addSender(ctx).id]);
	const codes = preflight(ctx, draft, draft.id)
		.items.filter((i) => i.level === "error")
		.map((i) => i.code);
	expect(codes).toEqual(["identity"]);
	expect(() => launchCampaign(ctx, draft.id)).toThrow();
	saveSettings(ctx, { company: "메일로", address: "서울시 중구 1" });
	expect(preflight(ctx, { ...draft, tracking: { opens: true, clicks: false } }, draft.id).ok).toBe(
		false,
	);
	expect(preflight(ctx, draft, draft.id).ok).toBe(true);
});
