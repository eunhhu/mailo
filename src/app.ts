import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { Elysia } from "elysia";
import { authenticateKey } from "./core/api-keys";
import type { Auth } from "./core/auth";
import { type Ctx, UserError } from "./core/ctx";
import { apiRoutes } from "./routes/api";
import { COOKIE, authRoutes } from "./routes/auth";
import { hookRoutes } from "./routes/hooks";
import { publicRoutes } from "./routes/public";
import { v1Routes } from "./routes/v1";

const CSP = [
	"default-src 'self'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: https:",
	"font-src 'self'",
	"frame-src 'self' about:",
	"object-src 'none'",
	"base-uri 'none'",
	"frame-ancestors 'none'",
].join("; ");

/** Browsers send Origin on every cross-site write, so a mismatch means another site is driving this session. */
function crossSite(request: Request): boolean {
	if (request.method === "GET" || request.method === "HEAD") return false;
	const origin = request.headers.get("origin");
	if (!origin) return false;
	try {
		return new URL(origin).host !== request.headers.get("host");
	} catch {
		return true;
	}
}

const deny = (status: number, error: string) => Response.json({ error }, { status });

export function createApp(ctx: Ctx, auth: Auth) {
	const { distDir } = ctx.config;
	return (
		new Elysia()
			// Runs before the body is read, so strangers can't make the server parse or validate anything.
			.onRequest(({ request }) => {
				const { pathname } = new URL(request.url);
				if (pathname.startsWith("/v1/")) {
					if (!authenticateKey(ctx, request.headers.get("authorization")))
						return deny(401, "Invalid API key");
				} else if (pathname.startsWith("/api/")) {
					if (crossSite(request)) return deny(403, "허용되지 않은 출처입니다");
					if (!pathname.startsWith("/api/auth/")) {
						const token = request.headers
							.get("cookie")
							?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))?.[1];
						if (!auth.session(token)) return deny(401, "로그인이 필요합니다");
					}
				}
			})
			.onError(({ error, code, set }) => {
				if (error instanceof UserError) {
					set.status = error.status;
					return { error: error.message };
				}
				if (code === "VALIDATION") {
					set.status = 422;
					const first = error.all?.[0] as { path?: string; summary?: string } | undefined;
					return {
						error: `입력값이 올바르지 않습니다${first?.path ? ` (${first.path.slice(1)}: ${first.summary})` : ""}`,
					};
				}
				if (code === "PARSE") {
					set.status = 400;
					return { error: "요청 본문을 읽을 수 없습니다" };
				}
				if (code === "NOT_FOUND") {
					set.status = 404;
					return { error: "Not found" };
				}
				console.error(error);
				set.status = 500;
				return { error: "서버 오류가 발생했습니다" };
			})
			.get("/healthz", () => ({ ok: ctx.db.get("SELECT 1") !== null }))
			.use(publicRoutes(ctx))
			.use(hookRoutes(ctx))
			.use(v1Routes(ctx))
			.use(authRoutes(ctx, auth))
			.use(apiRoutes(ctx))
			.get("/*", ({ params, status }) => {
				const path = decodeURIComponent(params["*"] ?? "");
				if (path.startsWith("api/") || path.startsWith("v1/"))
					return status(404, { error: "Not found" });
				const file = resolve(join(distDir, path));
				const known =
					path !== "" && file.startsWith(`${distDir}/`) && existsSync(file) && !file.endsWith("/");
				if (known) {
					return new Response(Bun.file(file), {
						headers: {
							"cache-control": path.startsWith("assets/")
								? "public, max-age=31536000, immutable"
								: "no-cache",
							"x-content-type-options": "nosniff",
						},
					});
				}
				const index = join(distDir, "index.html");
				if (!existsSync(index)) return status(503, "Web app is not built. Run: bun run build");
				return new Response(Bun.file(index), {
					headers: {
						"content-type": "text/html; charset=utf-8",
						"cache-control": "no-cache",
						"content-security-policy": CSP,
						"referrer-policy": "same-origin",
						"x-content-type-options": "nosniff",
					},
				});
			})
	);
}
