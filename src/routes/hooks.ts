import { Elysia } from "elysia";
import { type ConnectionRow, adapterContext, credentials } from "../core/connections";
import type { Ctx } from "../core/ctx";
import { applyEvent } from "../core/events";
import { call } from "../providers/http";
import { getAdapter } from "../providers/registry";
import { HookRejected } from "../providers/types";

const MAX_BODY = 5 * 1024 * 1024;

/** Vendor callbacks. Public by nature, so nothing is read before the adapter has authenticated the raw body. */
export function hookRoutes(ctx: Ctx) {
	return new Elysia().post(
		"/hooks/:id",
		async ({ params, request, status }) => {
			const row = ctx.db.get<ConnectionRow>("SELECT * FROM connections WHERE id = ?", params.id);
			const adapter = row ? getAdapter(row.provider) : null;
			if (!row || !adapter?.parseWebhook) return status(404, { error: "Not found" });
			const body = await request.text();
			if (body.length > MAX_BODY) return status(413, { error: "Too large" });
			const context = adapterContext(ctx, row.id);
			try {
				const result = await adapter.parseWebhook(
					{ headers: request.headers, body, hookToken: row.hook_token },
					credentials(ctx, row),
					context,
				);
				if (result.confirmUrl) await call(context, result.confirmUrl, { method: "GET" });
				let applied = 0;
				for (const event of result.events) if (applyEvent(ctx, row.id, event)) applied++;
				// Proof that the hook is wired up, even when the event was about mail sent elsewhere.
				ctx.db.run("UPDATE connections SET last_event_at = ? WHERE id = ?", ctx.now(), row.id);
				ctx.bus.emit("connections");
				return { received: result.events.length, applied };
			} catch (error) {
				if (error instanceof HookRejected) return status(401, { error: error.message });
				throw error;
			}
		},
		{ parse: "none" },
	);
}
