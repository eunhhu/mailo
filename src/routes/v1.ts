import { Elysia, t } from "elysia";
import { Limiter } from "../core/auth";
import { upsertContact } from "../core/contacts";
import type { Ctx } from "../core/ctx";
import { getMessage, sendDirect } from "../core/messages";
import { recordInbound } from "../core/replies";
import { addSuppressions } from "../core/suppressions";
import { MINUTE } from "../shared/time";

const stringList = t.Union([t.String(), t.Array(t.String())]);

/** The API other services call. Keys are checked in app.ts before the body is read; here they are only rate limited. */
export function v1Routes(ctx: Ctx) {
	const limiter = new Limiter(600, MINUTE);
	return new Elysia({ prefix: "/v1" })
		.onBeforeHandle(({ request, status }) => {
			if (!limiter.check(request.headers.get("authorization") ?? "", ctx.now()))
				return status(429, { error: "Too many requests" });
		})
		.post(
			"/messages",
			({ body, request, set }) => {
				const { to, send_at, reply_to, template_id, ...rest } = body;
				set.status = 202;
				return {
					messages: sendDirect(ctx, {
						...rest,
						to: Array.isArray(to) ? to : [to],
						replyTo: reply_to,
						templateId: template_id,
						sendAt: send_at ? Date.parse(send_at) || undefined : undefined,
						attachments: body.attachments?.map((a) => ({
							filename: a.filename,
							content: a.content,
							contentType: a.content_type ?? "application/octet-stream",
						})),
						idempotencyKey: request.headers.get("idempotency-key")?.slice(0, 200) || undefined,
					}),
				};
			},
			{
				body: t.Object({
					from: t.String(),
					to: stringList,
					subject: t.Optional(t.String()),
					html: t.Optional(t.String()),
					text: t.Optional(t.String()),
					template_id: t.Optional(t.String()),
					variables: t.Optional(t.Record(t.String(), t.String())),
					stream: t.Optional(t.Union([t.Literal("transactional"), t.Literal("marketing")])),
					tags: t.Optional(t.Array(t.String())),
					reply_to: t.Optional(t.String()),
					headers: t.Optional(t.Record(t.String(), t.String())),
					send_at: t.Optional(t.String()),
					attachments: t.Optional(
						t.Array(
							t.Object({
								filename: t.String(),
								content: t.String(),
								content_type: t.Optional(t.String()),
							}),
						),
					),
				}),
			},
		)
		.get("/messages/:id", ({ params }) => {
			const m = getMessage(ctx, params.id);
			return {
				id: m.id,
				status: m.status,
				to: m.to,
				from: m.from,
				subject: m.subject,
				provider: m.provider,
				error: m.error,
				created_at: new Date(m.createdAt).toISOString(),
				sent_at: m.sentAt ? new Date(m.sentAt).toISOString() : null,
				delivered_at: m.deliveredAt ? new Date(m.deliveredAt).toISOString() : null,
				events: m.events.map((e) => ({
					type: e.type,
					at: new Date(e.at).toISOString(),
					detail: e.detail,
				})),
			};
		})
		.post(
			"/contacts",
			({ body }) =>
				upsertContact(
					ctx,
					{
						email: body.email,
						firstName: body.first_name,
						lastName: body.last_name,
						company: body.company,
						attrs: body.attrs,
						tags: body.tags,
					},
					"api",
				),
			{
				body: t.Object({
					email: t.String(),
					first_name: t.Optional(t.String()),
					last_name: t.Optional(t.String()),
					company: t.Optional(t.String()),
					attrs: t.Optional(t.Record(t.String(), t.String())),
					tags: t.Optional(t.Array(t.String())),
				}),
			},
		)
		.post(
			"/suppressions",
			({ body }) =>
				addSuppressions(ctx, Array.isArray(body.value) ? body.value : [body.value], "api"),
			{
				body: t.Object({ value: stringList }),
			},
		)
		.post(
			"/inbound",
			({ body }) => ({
				matched: recordInbound(ctx, {
					id: body.message_id ?? `${body.from}:${body.received_at ?? ""}:${body.subject}`,
					from: body.from,
					fromName: body.from_name,
					subject: body.subject,
					text: body.text,
					references: body.references ?? [],
					auto: body.auto ?? false,
					at: body.received_at ? Date.parse(body.received_at) || ctx.now() : ctx.now(),
				}),
			}),
			{
				body: t.Object({
					from: t.String(),
					from_name: t.Optional(t.String()),
					subject: t.String(),
					text: t.String(),
					message_id: t.Optional(t.String()),
					references: t.Optional(t.Array(t.String())),
					auto: t.Optional(t.Boolean()),
					received_at: t.Optional(t.String()),
				}),
			},
		);
}
