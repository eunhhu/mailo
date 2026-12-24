import { beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createApp } from "../src/app";
import { createApiKey } from "../src/core/api-keys";
import { Auth } from "../src/core/auth";
import type { Ctx } from "../src/core/ctx";
import { getMessage, sendDirect } from "../src/core/messages";
import { compose } from "../src/core/render";
import { blockedReason } from "../src/core/suppressions";
import { addSender, resendConnection, testCtx, workspace } from "./helpers";

let ctx: Ctx;
let auth: Auth;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
	ctx = testCtx();
	auth = new Auth(ctx);
	app = createApp(ctx, auth);
});

const call = (path: string, init: RequestInit & { json?: unknown } = {}) => {
	const { json, ...rest } = init;
	const headers = new Headers(rest.headers);
	if (json !== undefined) headers.set("content-type", "application/json");
	return app.handle(
		new Request(`http://localhost${path}`, {
			...rest,
			headers,
			body: json === undefined ? rest.body : JSON.stringify(json),
		}),
	);
};

async function signIn(): Promise<string> {
	const response = await call("/api/auth/setup", {
		method: "POST",
		json: { code: auth.setupCode, username: "admin", password: "correct-horse" },
	});
	expect(response.status).toBe(200);
	return (response.headers.get("set-cookie") ?? "").split(";")[0];
}

describe("sign in", () => {
	test("first run needs the code from the server log, once", async () => {
		expect(await (await call("/api/auth/state")).json()).toEqual({ configured: false, user: null });
		const wrong = await call("/api/auth/setup", {
			method: "POST",
			json: { code: "nope", username: "admin", password: "correct-horse" },
		});
		expect(wrong.status).toBe(403);
		const cookie = await signIn();
		expect(
			(
				await call("/api/auth/setup", {
					method: "POST",
					json: { code: auth.setupCode, username: "x2", password: "correct-horse" },
				})
			).status,
		).toBe(409);
		expect(await (await call("/api/auth/state", { headers: { cookie } })).json()).toEqual({
			configured: true,
			user: { username: "admin", timezone: "Asia/Seoul" },
		});
	});

	test("wrong passwords are refused and then throttled", async () => {
		await signIn();
		const attempt = () =>
			call("/api/auth/login", {
				method: "POST",
				json: { username: "admin", password: "wrong-password" },
			});
		expect((await attempt()).status).toBe(401);
		for (let i = 0; i < 9; i++) await attempt();
		expect((await attempt()).status).toBe(429);
	});

	test("every API route is closed without a session", async () => {
		await signIn();
		for (const path of [
			"/api/overview",
			"/api/connections",
			"/api/contacts",
			"/api/messages",
			"/api/settings",
			"/api/stream",
			"/api/api-keys",
		]) {
			expect([path, (await call(path)).status]).toEqual([path, 401]);
		}
		expect((await call("/api/bulk/analyze", { method: "POST", json: {} })).status).not.toBe(200);
		expect((await call("/api/connections/x", { method: "DELETE" })).status).toBe(401);
	});

	test("writes from another site are refused", async () => {
		const cookie = await signIn();
		const headers = { cookie, host: "localhost" };
		expect(
			(
				await call("/api/settings", {
					method: "PATCH",
					json: { company: "x" },
					headers: { ...headers, origin: "https://evil.com" },
				})
			).status,
		).toBe(403);
		expect(
			(
				await call("/api/settings", {
					method: "PATCH",
					json: { company: "x" },
					headers: { ...headers, origin: "http://localhost" },
				})
			).status,
		).toBe(200);
	});
});

test("stored credentials never come back", async () => {
	const cookie = await signIn();
	resendConnection(ctx);
	const text = await (await call("/api/connections", { headers: { cookie } })).text();
	expect(text).toContain('"secretsSet":["api_key","webhook_secret"]');
	expect(text).not.toContain("re_test");
	expect(ctx.db.get<{ secrets: string }>("SELECT secrets FROM connections")?.secrets).not.toContain(
		"re_test",
	);
});

test("webhooks: signed events apply, unsigned ones bounce off", async () => {
	const connection = resendConnection(ctx);
	const [{ id }] = sendDirect(ctx, {
		from: addSender(ctx).id,
		to: ["a@example.com"],
		subject: "s",
		body: "b",
	});
	const body = JSON.stringify({
		type: "email.delivered",
		created_at: new Date().toISOString(),
		data: { email_id: "e", tags: { mailo_id: id } },
	});
	const timestamp = Math.floor(Date.now() / 1000);
	const signature = createHmac("sha256", "secret")
		.update(`evt.${timestamp}.${body}`)
		.digest("base64");
	const post = (sig: string) =>
		call(`/hooks/${connection.id}`, {
			method: "POST",
			body,
			headers: {
				"content-type": "application/json",
				"svix-id": "evt",
				"svix-timestamp": String(timestamp),
				"svix-signature": `v1,${sig}`,
			},
		});
	expect((await post("bad")).status).toBe(401);
	expect(await (await post(signature)).json()).toEqual({ received: 1, applied: 1 });
	expect(await (await post(signature)).json()).toEqual({ received: 1, applied: 0 });
	expect(getMessage(ctx, id).status).toBe("delivered");
});

describe("public links", () => {
	const setup = () => {
		workspace(ctx);
		const [{ id }] = sendDirect(ctx, {
			from: addSender(ctx).id,
			to: ["a@example.com"],
			subject: "s",
			body: "b",
			stream: "marketing",
		});
		const out = compose(ctx, {
			messageId: id,
			stream: "marketing",
			subject: "s",
			body: "[go](https://acme.com/x?a=1&b=2)",
			format: "text",
			variables: {},
			tracking: { opens: true, clicks: true },
		});
		return {
			id,
			html: out.html,
			unsubscribe: new URL(out.headers["List-Unsubscribe"].slice(1, -1)).pathname,
		};
	};

	test("opening the unsubscribe page changes nothing, posting does", async () => {
		const { unsubscribe } = setup();
		expect((await call(unsubscribe)).status).toBe(200);
		expect(blockedReason(ctx, "a@example.com", "marketing")).toBeNull();
		const post = await call(unsubscribe, {
			method: "POST",
			body: "List-Unsubscribe=One-Click",
			headers: { "content-type": "application/x-www-form-urlencoded" },
		});
		expect(post.status).toBe(200);
		expect(blockedReason(ctx, "a@example.com", "marketing")).not.toBeNull();
		expect(blockedReason(ctx, "a@example.com", "transactional")).toBeNull();
	});

	test("click links go only where the signature says", async () => {
		const { id, html } = setup();
		const link = html.match(/https:\/\/mail\.example\.com(\/t\/c\/[^"]+)/)?.[1] as string;
		const ok = await call(link);
		expect(ok.status).toBe(302);
		expect(ok.headers.get("location")).toBe("https://acme.com/x?a=1&b=2");
		expect(getMessage(ctx, id).clickedAt).not.toBeNull();
		const forged = await call(
			`/t/c/${Buffer.from(JSON.stringify([id, "https://evil.com"])).toString("base64url")}.AAAA`,
		);
		expect(forged.headers.get("location")).toBeNull();
		const token = link.split("/").pop() as string;
		expect(await (await call(`/u/${token}`, { method: "POST" })).text()).toContain(
			"확인할 수 없습니다",
		);
	});
});

test("the v1 API sends, deduplicates and reports", async () => {
	addSender(ctx, "app@acme.com");
	const { key } = createApiKey(ctx, "server");
	const headers = { authorization: `Bearer ${key}`, "idempotency-key": "order-1" };
	const send = () =>
		call("/v1/messages", {
			method: "POST",
			headers,
			json: { from: "app@acme.com", to: "a@example.com", subject: "hi", text: "body" },
		});
	expect((await call("/v1/messages", { method: "POST", json: {} })).status).toBe(401);
	const first = await send();
	expect(first.status).toBe(202);
	const { messages } = (await first.json()) as { messages: { id: string }[] };
	expect(((await (await send()).json()) as { messages: { id: string }[] }).messages[0].id).toBe(
		messages[0].id,
	);
	expect(await (await call(`/v1/messages/${messages[0].id}`, { headers })).json()).toMatchObject({
		status: "queued",
		to: "a@example.com",
	});
	const injected = await call("/v1/messages", {
		method: "POST",
		headers: { authorization: `Bearer ${key}` },
		json: {
			from: "app@acme.com",
			to: "a@example.com",
			subject: "hi",
			text: "b",
			headers: { Bcc: "x@y.com" },
		},
	});
	expect(injected.status).toBe(400);
});

test("static files can't be escaped", async () => {
	const response = await call("/..%2f..%2fpackage.json");
	expect(await response.text()).not.toContain('"mailo"');
});
