import { Elysia, t } from "elysia";
import { type Auth, SESSION_MAX_AGE } from "../core/auth";
import type { Ctx } from "../core/ctx";
import { getSettings } from "../core/settings";

export const COOKIE = "mailo_session";

export function authRoutes(ctx: Ctx, auth: Auth) {
	const options = (request: Request) => ({
		httpOnly: true,
		sameSite: "lax" as const,
		path: "/",
		secure:
			request.headers.get("x-forwarded-proto") === "https" ||
			new URL(request.url).protocol === "https:" ||
			(getSettings(ctx).publicUrl.startsWith("https://") &&
				!/^(localhost|127\.|\[::1\])/.test(request.headers.get("host") ?? "")),
		maxAge: SESSION_MAX_AGE,
	});
	const session = (username: string) => ({ username, timezone: getSettings(ctx).timezone });
	return new Elysia({ prefix: "/api/auth" })
		.get("/state", ({ cookie }) => {
			const user = auth.session(cookie[COOKIE]?.value as string | undefined);
			return { configured: auth.configured(), user: user ? session(user.username) : null };
		})
		.post(
			"/setup",
			async ({ body, cookie, request }) => {
				const token = await auth.setup(body.code, body.username, body.password);
				cookie[COOKIE].set({ value: token, ...options(request) });
				return session(body.username.trim());
			},
			{ body: t.Object({ code: t.String(), username: t.String(), password: t.String() }) },
		)
		.post(
			"/login",
			async ({ body, cookie, request }) => {
				const token = await auth.login(body.username, body.password);
				cookie[COOKIE].set({ value: token, ...options(request) });
				return session(body.username.trim());
			},
			{ body: t.Object({ username: t.String(), password: t.String() }) },
		)
		.post("/logout", ({ cookie }) => {
			auth.logout(cookie[COOKIE]?.value as string | undefined);
			cookie[COOKIE].remove();
			return { ok: true };
		})
		.post(
			"/password",
			async ({ body, cookie, request, status }) => {
				const user = auth.session(cookie[COOKIE]?.value as string | undefined);
				if (!user) return status(401, { error: "로그인이 필요합니다" });
				const token = await auth.changePassword(user, body.current, body.next);
				cookie[COOKIE].set({ value: token, ...options(request) });
				return { ok: true };
			},
			{ body: t.Object({ current: t.String(), next: t.String() }) },
		);
}
