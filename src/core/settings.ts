import { isTimezone } from "../shared/time";
import type { Settings } from "../shared/types";
import { type Ctx, UserError } from "./ctx";

export const DEFAULT_SETTINGS: Settings = {
	company: "",
	address: "",
	publicUrl: "",
	timezone: "Asia/Seoul",
	footer:
		"{{workspace.company}} · {{workspace.address}}\n이런 메일을 더 받지 않으시려면 [수신거부]({{unsubscribe_url}})를 눌러 주세요.",
	adLabel: true,
	guard: { enabled: true, maxBounceRate: 4, maxComplaintRate: 0.1, minSample: 50 },
};

export function getSettings(ctx: Ctx): Settings {
	const row = ctx.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'workspace'");
	return row ? { ...DEFAULT_SETTINGS, ...JSON.parse(row.value) } : DEFAULT_SETTINGS;
}

export function saveSettings(ctx: Ctx, patch: Partial<Settings>): Settings {
	const next = { ...getSettings(ctx), ...patch };
	next.publicUrl = normalizeUrl(next.publicUrl);
	if (!isTimezone(next.timezone)) throw new UserError("알 수 없는 시간대입니다");
	ctx.db.run(
		"INSERT INTO settings (key, value) VALUES ('workspace', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
		JSON.stringify(next),
	);
	return next;
}

function normalizeUrl(value: string): string {
	const trimmed = value.trim().replace(/\/+$/, "");
	if (!trimmed) return "";
	let url: URL;
	try {
		url = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
	} catch {
		throw new UserError("공개 주소 형식이 올바르지 않습니다");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:")
		throw new UserError("공개 주소는 https로 시작해야 합니다");
	return url.origin + url.pathname.replace(/\/+$/, "");
}

/** Base for links in outgoing mail and webhook URLs. Falls back to the local listener for practice runs. */
export function publicUrl(ctx: Ctx): string {
	return getSettings(ctx).publicUrl || `http://localhost:${ctx.config.port}`;
}
