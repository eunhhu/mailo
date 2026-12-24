import type { ProviderInfo } from "../shared/types";
import { cloudflare } from "./cloudflare";
import { mailgun } from "./mailgun";
import { postmark } from "./postmark";
import { resend } from "./resend";
import { sandbox } from "./sandbox";
import { sendgrid } from "./sendgrid";
import { ses } from "./ses";
import { smtp } from "./smtp";
import type { ProviderAdapter } from "./types";

/** Adding a vendor means writing one adapter file and listing it here; the UI is generated from it. */
const ADAPTERS: ProviderAdapter[] = [
	resend,
	ses,
	mailgun,
	sendgrid,
	cloudflare,
	postmark,
	smtp,
	sandbox,
];

const byId = new Map(ADAPTERS.map((adapter) => [adapter.id, adapter]));

export function getAdapter(id: string): ProviderAdapter {
	const adapter = byId.get(id);
	if (!adapter) throw new Error(`Unknown provider: ${id}`);
	return adapter;
}

export function hasAdapter(id: string): boolean {
	return byId.has(id);
}

export function listProviders(): ProviderInfo[] {
	return ADAPTERS.map(
		({
			send: _s,
			sendBatch: _b,
			verify: _v,
			parseWebhook: _p,
			installWebhook: _i,
			domains: _m,
			dispose: _d,
			...info
		}) => info,
	);
}
