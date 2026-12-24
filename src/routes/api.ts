import { Elysia, t } from "elysia";
import { createApiKey, deleteApiKey, listApiKeys } from "../core/api-keys";
import { analyzeBulk, launchBulk, preflightBulk } from "../core/bulk";
import {
	archiveCampaign,
	deleteCampaign,
	duplicateCampaign,
	enrollAudience,
	getCampaign,
	launchCampaign,
	listCampaigns,
	listEnrollments,
	pauseCampaign,
	preflight,
	resumeCampaign,
	saveCampaign,
	setSpacing,
	stepReport,
} from "../core/campaigns";
import {
	createConnection,
	createProviderDomain,
	deleteConnection,
	hookToken,
	installWebhook,
	listConnections,
	listProviderDomains,
	testCredentials,
	updateConnection,
	verifyConnection,
	verifyProviderDomain,
} from "../core/connections";
import {
	bulkContacts,
	contactsCsv,
	getContact,
	importContacts,
	listAttrKeys,
	listContacts,
	listTags,
	updateContact,
	upsertContact,
} from "../core/contacts";
import type { Ctx, Topic } from "../core/ctx";
import {
	cancelMessage,
	getMessage,
	listMessages,
	retryMessage,
	sendDirect,
	sendTest,
} from "../core/messages";
import { sendFirst } from "../core/queue";
import { listReplies, markReply, pollMailboxes } from "../core/replies";
import { deleteRoute, listRoutes, planRoute, reorderRoutes, saveRoute } from "../core/router";
import {
	checkSenderDns,
	deleteSender,
	listSenders,
	saveSender,
	testMailbox,
} from "../core/senders";
import { getSettings, saveSettings } from "../core/settings";
import { overview } from "../core/stats";
import { addSuppressions, listSuppressions, removeSuppression } from "../core/suppressions";
import { deleteTemplate, listTemplates, saveTemplate } from "../core/templates";
import { listProviders } from "../providers/registry";
import type { Stream } from "../shared/types";

const stream = t.Union([t.Literal("transactional"), t.Literal("marketing"), t.Literal("cold")]);
const bulkStream = t.Union([t.Literal("marketing"), t.Literal("cold")]);
const format = t.Union([t.Literal("text"), t.Literal("html")]);
const nullableNumber = t.Union([t.Number({ minimum: 0 }), t.Null()]);
const values = t.Record(t.String(), t.Union([t.String(), t.Number(), t.Boolean()]));
const sendWindow = t.Object({
	timezone: t.String(),
	days: t.Array(t.Integer({ minimum: 0, maximum: 6 })),
	start: t.String(),
	end: t.String(),
});
const pacing = t.Object({
	dailyLimit: nullableNumber,
	gapSeconds: t.Number({ minimum: 0 }),
	jitterSeconds: t.Number({ minimum: 0 }),
});
const guard = t.Object({
	enabled: t.Boolean(),
	maxBounceRate: t.Number({ minimum: 0, maximum: 100 }),
	maxComplaintRate: t.Number({ minimum: 0, maximum: 100 }),
	minSample: t.Integer({ minimum: 1 }),
});
const campaign = t.Object({
	name: t.String({ maxLength: 200 }),
	stream: bulkStream,
	senderIds: t.Array(t.String()),
	audience: t.Object({
		tags: t.Array(t.String()),
		excludeTags: t.Array(t.String()),
		skipBusy: t.Boolean(),
		quietDays: t.Integer({ minimum: 0 }),
	}),
	window: sendWindow,
	pacing,
	tracking: t.Object({ opens: t.Boolean(), clicks: t.Boolean() }),
	guard,
	adLabel: t.Boolean(),
	stopOnReply: t.Boolean(),
	startAt: t.Union([t.Number(), t.Null()]),
	steps: t.Array(
		t.Object({
			id: t.String(),
			delayMinutes: t.Number({ minimum: 0 }),
			condition: t.Union([t.Literal("always"), t.Literal("not_opened"), t.Literal("not_clicked")]),
			sameThread: t.Boolean(),
			variants: t.Array(
				t.Object({
					id: t.String(),
					subject: t.String(),
					body: t.String(),
					format,
					weight: t.Number({ minimum: 0 }),
				}),
			),
		}),
	),
});
const connection = {
	name: t.String({ maxLength: 100 }),
	values,
	enabled: t.Optional(t.Boolean()),
	streams: t.Optional(t.Array(stream)),
	policyAccepted: t.Optional(t.Boolean()),
	ratePerSec: t.Optional(t.Number({ minimum: 0.01, maximum: 1000 })),
	dailyLimit: t.Optional(nullableNumber),
	warmup: t.Optional(
		t.Union([
			t.Object({
				enabled: t.Boolean(),
				startPerDay: t.Integer({ minimum: 1 }),
				growth: t.Number({ minimum: 0, maximum: 500 }),
			}),
			t.Null(),
		]),
	),
};
const mailbox = t.Object({
	host: t.String(),
	port: t.Integer(),
	user: t.String(),
	password: t.String(),
});
const sender = t.Object({
	name: t.String({ maxLength: 100 }),
	email: t.String(),
	replyTo: t.Optional(t.Union([t.String(), t.Null()])),
	signature: t.Optional(t.String()),
	dailyLimit: t.Optional(nullableNumber),
	connectionIds: t.Optional(t.Array(t.String())),
	mailbox: t.Optional(t.Union([mailbox, t.Null()])),
});
const route = t.Object({
	name: t.String({ maxLength: 100 }),
	enabled: t.Boolean(),
	match: t.Object({
		streams: t.Optional(t.Array(stream)),
		tags: t.Optional(t.Array(t.String())),
		senderIds: t.Optional(t.Array(t.String())),
		campaignIds: t.Optional(t.Array(t.String())),
		recipientDomains: t.Optional(t.Array(t.String())),
		recipientProviders: t.Optional(t.Array(t.String())),
	}),
	strategy: t.Union([t.Literal("priority"), t.Literal("weighted"), t.Literal("balanced")]),
	targets: t.Array(t.Object({ connectionId: t.String(), weight: t.Number({ minimum: 0 }) })),
});
const bulkSource = { csv: t.String(), mapping: t.Array(t.String()), hasHeader: t.Boolean() };
const bulkContent = {
	senderId: t.Union([t.String(), t.Null()]),
	stream: bulkStream,
	subject: t.String(),
	body: t.String(),
	format,
	adLabel: t.Boolean(),
};
const attrs = t.Optional(t.Record(t.String(), t.String()));
const contactFields = {
	firstName: t.Optional(t.String()),
	lastName: t.Optional(t.String()),
	company: t.Optional(t.String()),
	attrs,
	tags: t.Optional(t.Array(t.String())),
};

const page = (query: Record<string, string | undefined>, size = 50) => ({
	limit: Math.min(200, Math.max(1, Number(query.limit) || size)),
	offset: Math.max(0, Number(query.offset) || 0),
});

/** Everything the web app calls. Mounted behind the session check in app.ts. */
export function apiRoutes(ctx: Ctx) {
	return (
		new Elysia({ prefix: "/api" })
			.get("/overview", () => overview(ctx))
			.get("/settings", () => getSettings(ctx))
			.patch("/settings", ({ body }) => saveSettings(ctx, body), {
				body: t.Partial(
					t.Object({
						company: t.String({ maxLength: 200 }),
						address: t.String({ maxLength: 300 }),
						publicUrl: t.String({ maxLength: 300 }),
						timezone: t.String(),
						footer: t.String({ maxLength: 4000 }),
						adLabel: t.Boolean(),
						guard,
					}),
				),
			})
			.get("/stream", ({ request }) => {
				const encoder = new TextEncoder();
				let close = () => {};
				const body = new ReadableStream({
					start(controller) {
						const send = (text: string) => {
							try {
								controller.enqueue(encoder.encode(text));
							} catch {
								close();
							}
						};
						const stop = ctx.bus.subscribe((topics: Topic[]) =>
							send(`data: ${JSON.stringify(topics)}\n\n`),
						);
						const ping = setInterval(() => send(": ping\n\n"), 5000);
						close = () => {
							stop();
							clearInterval(ping);
						};
						request.signal.addEventListener("abort", close);
						send(": open\n\n");
					},
					cancel: () => close(),
				});
				return new Response(body, {
					headers: {
						"content-type": "text/event-stream",
						"cache-control": "no-cache",
						"x-accel-buffering": "no",
					},
				});
			})

			// Connections
			.get("/providers", () => listProviders())
			.get("/connections", () => listConnections(ctx))
			.post(
				"/connections/test",
				({ body }) => testCredentials(ctx, body.provider, body.values, body.id),
				{
					body: t.Object({ provider: t.String(), values, id: t.Optional(t.String()) }),
				},
			)
			.post(
				"/connections",
				async ({ body, status }) => {
					const verified = await testCredentials(ctx, body.provider, body.values);
					if (!verified.ok && !body.force)
						return status(422, { error: verified.message, verify: verified });
					return createConnection(ctx, body, verified);
				},
				{ body: t.Object({ provider: t.String(), force: t.Optional(t.Boolean()), ...connection }) },
			)
			.patch("/connections/:id", ({ params, body }) => updateConnection(ctx, params.id, body), {
				body: t.Partial(t.Object(connection)),
			})
			.delete("/connections/:id", ({ params }) => {
				deleteConnection(ctx, params.id);
				return { ok: true };
			})
			.post("/connections/:id/verify", ({ params }) => verifyConnection(ctx, params.id))
			.post("/connections/:id/webhook", ({ params }) => installWebhook(ctx, params.id))
			.get("/connections/:id/hook-token", ({ params }) => ({ token: hookToken(ctx, params.id) }))
			.get("/connections/:id/domains", ({ params }) => listProviderDomains(ctx, params.id))
			.post(
				"/connections/:id/domains",
				({ params, body }) => createProviderDomain(ctx, params.id, body.name),
				{
					body: t.Object({ name: t.String() }),
				},
			)
			.post("/connections/:id/domains/:domainId/verify", async ({ params }) => {
				await verifyProviderDomain(ctx, params.id, params.domainId);
				return { ok: true };
			})
			.post(
				"/connections/:id/test-mail",
				({ params, body }) => sendTest(ctx, params.id, body.senderId, body.to),
				{
					body: t.Object({ senderId: t.String(), to: t.String() }),
				},
			)

			// Senders
			.get("/senders", () => listSenders(ctx))
			.post("/senders", ({ body }) => saveSender(ctx, body), { body: sender })
			.put("/senders/:id", ({ params, body }) => saveSender(ctx, body, params.id), { body: sender })
			.delete("/senders/:id", ({ params }) => {
				deleteSender(ctx, params.id);
				return { ok: true };
			})
			.post("/senders/:id/dns", ({ params }) => checkSenderDns(ctx, params.id))
			.post("/senders/mailbox-test", ({ body }) => testMailbox(ctx, body.mailbox, body.senderId), {
				body: t.Object({ mailbox, senderId: t.Optional(t.String()) }),
			})

			// Routing
			.get("/routes", () => listRoutes(ctx))
			.post("/routes", ({ body }) => saveRoute(ctx, body), { body: route })
			.put("/routes/:id", ({ params, body }) => saveRoute(ctx, body, params.id), { body: route })
			.delete("/routes/:id", ({ params }) => {
				deleteRoute(ctx, params.id);
				return { ok: true };
			})
			.post("/routes/reorder", ({ body }) => reorderRoutes(ctx, body.ids), {
				body: t.Object({ ids: t.Array(t.String()) }),
			})
			.post(
				"/routes/simulate",
				({ body }) => {
					const share = new Map<string, number>();
					const input = { ...body, stream: body.stream as Stream };
					const { trace } = planRoute(ctx, { ...input, seed: "simulate" });
					const rounds = 1000;
					for (let i = 0; i < (trace.strategy === "priority" ? 1 : rounds); i++) {
						const first = planRoute(ctx, { ...input, seed: `simulate-${i}` }).rows[0];
						if (first)
							share.set(
								first.id,
								(share.get(first.id) ?? 0) + (trace.strategy === "priority" ? 1 : 1 / rounds),
							);
					}
					return { trace, share: Object.fromEntries(share) };
				},
				{
					body: t.Object({
						stream,
						to: t.String(),
						tags: t.Array(t.String()),
						senderId: t.Union([t.String(), t.Null()]),
						campaignId: t.Union([t.String(), t.Null()]),
					}),
				},
			)

			// Contacts
			.get("/contacts", ({ query }) =>
				listContacts(ctx, { query: query.q, tag: query.tag, status: query.status, ...page(query) }),
			)
			.get("/contacts/meta", () => ({ tags: listTags(ctx), attrs: listAttrKeys(ctx) }))
			// The picked people as a list file, so choosing by hand takes the same checked path as a CSV.
			.post("/contacts/csv", ({ body }) => contactsCsv(ctx, body), {
				body: t.Object({
					ids: t.Optional(t.Array(t.String())),
					query: t.Optional(t.String()),
					tag: t.Optional(t.String()),
					status: t.Optional(t.String()),
				}),
			})
			.get("/contacts/:id", ({ params }) => getContact(ctx, params.id))
			.post(
				"/contacts",
				({ body }) => {
					const { id } = upsertContact(ctx, body, "manual");
					ctx.bus.emit("contacts");
					return getContact(ctx, id);
				},
				{ body: t.Object({ email: t.String(), ...contactFields }) },
			)
			.patch("/contacts/:id", ({ params, body }) => updateContact(ctx, params.id, body), {
				body: t.Object(contactFields),
			})
			.post("/contacts/bulk", ({ body }) => ({ changed: bulkContacts(ctx, body.ids, body) }), {
				body: t.Object({
					ids: t.Array(t.String()),
					addTag: t.Optional(t.String()),
					removeTag: t.Optional(t.String()),
					remove: t.Optional(t.Boolean()),
				}),
			})
			.post("/contacts/import", ({ body }) => importContacts(ctx, body), {
				body: t.Object({ ...bulkSource, tags: t.Array(t.String()), checkMx: t.Boolean() }),
			})

			// Suppressions
			.get("/suppressions", ({ query }) => {
				const { limit, offset } = page(query);
				return listSuppressions(ctx, query.q ?? "", limit, offset);
			})
			.post("/suppressions", ({ body }) => addSuppressions(ctx, body.values), {
				body: t.Object({ values: t.Array(t.String()) }),
			})
			.delete("/suppressions/:id", ({ params }) => {
				removeSuppression(ctx, params.id);
				return { ok: true };
			})

			// CSV bulk send
			.post("/bulk/analyze", ({ body }) => analyzeBulk(ctx, body, body.content, body.offset), {
				body: t.Object({
					...bulkSource,
					content: t.Union([t.Object(bulkContent), t.Null()]),
					offset: t.Optional(t.Integer({ minimum: 0 })),
				}),
			})
			.post("/bulk/preflight", ({ body }) => preflightBulk(ctx, body), {
				body: t.Object({ ...bulkContent, window: sendWindow, pacing }),
			})
			.post("/bulk/launch", ({ body }) => launchBulk(ctx, body), {
				body: t.Object({
					...bulkSource,
					...bulkContent,
					name: t.String({ maxLength: 200 }),
					window: sendWindow,
					pacing,
					confirmed: t.Integer({ minimum: 1 }),
					checkMx: t.Boolean(),
				}),
			})

			// Campaigns
			.get("/campaigns", () => listCampaigns(ctx))
			.post("/campaigns", ({ body }) => saveCampaign(ctx, body), { body: campaign })
			.post("/campaigns/preflight", ({ body }) => preflight(ctx, body.campaign, body.id ?? null), {
				body: t.Object({ campaign, id: t.Optional(t.String()) }),
			})
			.get("/campaigns/:id", ({ params }) => getCampaign(ctx, params.id))
			.get("/campaigns/:id/report", ({ params }) => stepReport(ctx, params.id))
			.get("/campaigns/:id/people", ({ params, query }) => {
				const { limit, offset } = page(query);
				return listEnrollments(ctx, params.id, query.status ?? "", limit, offset);
			})
			.put("/campaigns/:id", ({ params, body }) => saveCampaign(ctx, body, params.id), {
				body: campaign,
			})
			.delete("/campaigns/:id", ({ params }) => {
				deleteCampaign(ctx, params.id);
				return { ok: true };
			})
			.post("/campaigns/:id/launch", ({ params }) => launchCampaign(ctx, params.id))
			.post("/campaigns/:id/pause", ({ params }) => {
				pauseCampaign(ctx, params.id);
				return getCampaign(ctx, params.id);
			})
			.post("/campaigns/:id/resume", ({ params }) => resumeCampaign(ctx, params.id))
			.post("/campaigns/:id/first", ({ params }) => {
				sendFirst(ctx, params.id);
				return getCampaign(ctx, params.id);
			})
			.post(
				"/campaigns/:id/spacing",
				({ params, body }) => setSpacing(ctx, params.id, body.gapSeconds, body.jitterSeconds),
				{ body: t.Pick(pacing, ["gapSeconds", "jitterSeconds"]) },
			)
			.post("/campaigns/:id/archive", ({ params }) => {
				archiveCampaign(ctx, params.id);
				return getCampaign(ctx, params.id);
			})
			.post("/campaigns/:id/duplicate", ({ params }) => duplicateCampaign(ctx, params.id))
			.post("/campaigns/:id/enroll", ({ params }) => ({ added: enrollAudience(ctx, params.id) }))

			// Messages
			.get("/messages", ({ query }) =>
				listMessages(ctx, {
					query: query.q,
					status: query.status,
					stream: query.stream,
					campaignId: query.campaign,
					connectionId: query.connection,
					contactId: query.contact,
					...page(query),
				}),
			)
			.get("/messages/:id", ({ params }) => getMessage(ctx, params.id))
			.post("/messages", ({ body }) => sendDirect(ctx, body), {
				body: t.Object({
					from: t.String(),
					to: t.Array(t.String()),
					subject: t.String(),
					body: t.String(),
					format: t.Optional(format),
					stream: t.Optional(stream),
					sendAt: t.Optional(t.Number()),
					idempotencyKey: t.Optional(t.String({ maxLength: 200 })),
					variables: t.Optional(t.Record(t.String(), t.String())),
					adLabel: t.Optional(t.Boolean()),
					attachments: t.Optional(
						t.Array(
							t.Object({ filename: t.String(), contentType: t.String(), content: t.String() }),
						),
					),
				}),
			})
			.post("/messages/:id/retry", ({ params }) => {
				retryMessage(ctx, params.id);
				return getMessage(ctx, params.id);
			})
			.post("/messages/:id/cancel", ({ params }) => {
				cancelMessage(ctx, params.id);
				return getMessage(ctx, params.id);
			})

			// Replies
			.get("/replies", ({ query }) => {
				const { limit, offset } = page(query);
				return listReplies(ctx, query.filter ?? "", limit, offset);
			})
			.patch("/replies/:id", ({ params, body }) => markReply(ctx, params.id, body.read), {
				body: t.Object({ read: t.Boolean() }),
			})
			.post("/replies/poll", () => pollMailboxes(ctx, true))

			// Templates and API keys
			.get("/templates", () => listTemplates(ctx))
			.post("/templates", ({ body }) => saveTemplate(ctx, body), {
				body: t.Object({
					id: t.Optional(t.String()),
					name: t.String(),
					subject: t.String(),
					body: t.String(),
					format,
				}),
			})
			.delete("/templates/:id", ({ params }) => {
				deleteTemplate(ctx, params.id);
				return { ok: true };
			})
			.get("/api-keys", () => listApiKeys(ctx))
			.post("/api-keys", ({ body }) => createApiKey(ctx, body.name), {
				body: t.Object({ name: t.String({ maxLength: 100 }) }),
			})
			.delete("/api-keys/:id", ({ params }) => {
				deleteApiKey(ctx, params.id);
				return { ok: true };
			})
	);
}
