import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { createConnection } from "../src/core/connections";
import { type Ctx, createCtx } from "../src/core/ctx";
import { saveSender } from "../src/core/senders";
import { saveSettings } from "../src/core/settings";
import { Db } from "../src/db";
import type { Connection, Sender, Stream } from "../src/shared/types";

export interface Recorded {
	url: string;
	method: string;
	headers: Headers;
	body: string;
	// biome-ignore lint/suspicious/noExplicitAny: assertions reach into arbitrary vendor payloads
	json: any;
	form: FormData | null;
}

export type Responder = (request: Recorded, index: number) => Response | Promise<Response>;

export function mockFetch(responder: Responder) {
	const calls: Recorded[] = [];
	const fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
		const form = init.body instanceof FormData ? init.body : null;
		const body = typeof init.body === "string" ? init.body : "";
		let json: unknown = null;
		try {
			json = JSON.parse(body);
		} catch {}
		const recorded: Recorded = {
			url,
			method: init.method ?? "GET",
			headers: new Headers(init.headers),
			body,
			json,
			form,
		};
		calls.push(recorded);
		return responder(recorded, calls.length - 1);
	};
	return { fetch, calls };
}

export const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
	new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });

export interface Clock {
	now: number;
	advance(ms: number): void;
}

export function createClock(iso = "2026-12-23T03:00:00Z"): Clock {
	return {
		now: Date.parse(iso),
		advance(ms) {
			this.now += ms;
		},
	};
}

export function testCtx(
	options: { fetch?: Ctx["fetch"]; clock?: Clock; db?: Db; dataDir?: string } = {},
): Ctx {
	const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), "mailo-test-"));
	const clock = options.clock;
	return createCtx(loadConfig({ MAILO_DATA_DIR: dataDir, MAILO_MASTER_KEY: "test-master-key" }), {
		db: options.db ?? new Db(join(dataDir, "mailo.db")),
		fetch:
			options.fetch ??
			(async (url) => {
				throw new Error(`Unexpected network call: ${url}`);
			}),
		now: clock ? () => clock.now : undefined,
		resolver: { txt: async () => [], mx: async () => ["mx.example.com"] },
	});
}

export const ALL: Stream[] = ["transactional", "marketing", "cold"];

export function workspace(ctx: Ctx): void {
	saveSettings(ctx, {
		company: "메일로",
		address: "서울시 중구 1",
		publicUrl: "https://mail.example.com",
	});
}

export function resendConnection(
	ctx: Ctx,
	extra: Partial<Parameters<typeof createConnection>[1]> = {},
): Connection {
	return createConnection(ctx, {
		provider: "resend",
		name: "Resend",
		values: {
			api_key: "re_test",
			webhook_secret: `whsec_${Buffer.from("secret").toString("base64")}`,
		},
		ratePerSec: 1000,
		...extra,
	});
}

export function sandboxConnection(
	ctx: Ctx,
	name = "Sandbox",
	extra: Partial<Parameters<typeof createConnection>[1]> = {},
): Connection {
	return createConnection(ctx, {
		provider: "sandbox",
		name,
		values: { bounce_rate: 0, open_rate: 0 },
		ratePerSec: 1000,
		streams: ALL,
		...extra,
	});
}

export function addSender(
	ctx: Ctx,
	email = "hello@acme.com",
	extra: Partial<Parameters<typeof saveSender>[1]> = {},
): Sender {
	return saveSender(ctx, { name: "김메일", email, ...extra });
}

export const ANYTIME = { timezone: "Asia/Seoul", days: [], start: "09:00", end: "18:00" };
export const NO_PACING = { dailyLimit: null, gapSeconds: 0, jitterSeconds: 0 };
