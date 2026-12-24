import { Elysia } from "elysia";
import type { Ctx } from "../core/ctx";
import { applyEvent } from "../core/events";
import { escapeHtml } from "../core/render";
import { getSettings } from "../core/settings";
import { suppress } from "../core/suppressions";

const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

/** Scanners fetch every link within moments of delivery; real people don't. */
const BOT =
	/bot|crawl|spider|preview|scanner|proofpoint|mimecast|barracuda|safelinks|urldefense|headless/i;

function page(title: string, body: string): Response {
	return new Response(
		`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>
		:root{color-scheme:light dark}body{margin:0;min-height:100dvh;display:grid;place-items:center;font:16px/1.65 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;background:light-dark(#eef1f5,#12151b);color:light-dark(#171b22,#e8ebf0)}
		main{width:min(420px,calc(100vw - 48px));padding:32px 0}h1{font-size:22px;line-height:1.35;margin:0 0 8px;text-wrap:balance}p{margin:0 0 20px;color:light-dark(#56606f,#a2abb9);overflow-wrap:anywhere}
		button{font:600 16px/1 inherit;font-family:inherit;padding:14px 20px;border:0;border-radius:8px;background:light-dark(#1f45c4,#8ea6ff);color:light-dark(#fff,#0f1320);cursor:pointer}button:focus-visible{outline:3px solid light-dark(#1f45c466,#8ea6ff66);outline-offset:2px}
		</style></head><body><main>${body}</main></body></html>`,
		{
			headers: {
				"content-type": "text/html; charset=utf-8",
				"cache-control": "no-store",
				"referrer-policy": "no-referrer",
			},
		},
	);
}

/** Links inside delivered mail. Every token is signed for one purpose, so none of them can be forged or repurposed. */
export function publicRoutes(ctx: Ctx) {
	const target = (token: string) => {
		const id = ctx.box.unsign("unsubscribe", token);
		return id
			? ctx.db.get<{ id: string; to_email: string }>(
					"SELECT id, to_email FROM messages WHERE id = ?",
					id,
				)
			: null;
	};
	const invalid = () =>
		page(
			"링크를 확인할 수 없습니다",
			"<h1>링크를 확인할 수 없습니다</h1><p>주소가 잘렸을 수 있습니다. 메일에 있는 링크를 다시 눌러 주세요.</p>",
		);

	return (
		new Elysia()
			// GET only asks: link scanners open every URL and must not unsubscribe anyone.
			.get("/u/:token", ({ params }) => {
				const message = target(params.token);
				if (!message) return invalid();
				const company = getSettings(ctx).company;
				return page(
					"수신거부",
					`<h1>메일을 더 받지 않으시겠어요?</h1><p>${escapeHtml(message.to_email)} 주소로 ${escapeHtml(company || "이 발신자")}의 메일이 더 이상 가지 않습니다.</p><form method="post"><button>수신거부</button></form>`,
				);
			})
			// RFC 8058: mail clients post here directly and must not be redirected.
			.post(
				"/u/:token",
				({ params }) => {
					const message = target(params.token);
					if (!message) return invalid();
					suppress(ctx, message.to_email, "unsubscribe", message.id);
					applyEvent(ctx, null, {
						type: "unsubscribed",
						dedupeId: `${message.id}:unsubscribe`,
						at: ctx.now(),
						mailoId: message.id,
					});
					return page(
						"수신거부 완료",
						`<h1>수신거부했습니다</h1><p>${escapeHtml(message.to_email)} 주소로 더 이상 메일을 보내지 않습니다.</p>`,
					);
				},
				{ parse: "none" },
			)
			.get("/t/o/:token", ({ params, request }) => {
				const id = ctx.box.unsign("open", params.token);
				if (id) {
					const agent = request.headers.get("user-agent") ?? "";
					applyEvent(ctx, null, {
						type: "opened",
						dedupeId: `${id}:open`,
						at: ctx.now(),
						mailoId: id,
						bot: BOT.test(agent),
					});
				}
				return new Response(PIXEL, {
					headers: { "content-type": "image/gif", "cache-control": "no-store, max-age=0" },
				});
			})
			.get("/t/c/:token", ({ params, request }) => {
				const payload = ctx.box.unsign("click", params.token);
				if (!payload) return invalid();
				const [id, url] = JSON.parse(payload) as [string, string];
				const agent = request.headers.get("user-agent") ?? "";
				const at = ctx.now();
				applyEvent(ctx, null, {
					type: "clicked",
					dedupeId: `${id}:click:${Bun.hash(url).toString(36)}`,
					at,
					mailoId: id,
					detail: url,
					bot: BOT.test(agent),
				});
				return new Response(null, {
					status: 302,
					headers: { location: url, "cache-control": "no-store" },
				});
			})
	);
}
