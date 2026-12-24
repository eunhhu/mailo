import { headerSafe } from "../lib/email";
import type { BodyFormat, Stream } from "../shared/types";
import type { Ctx } from "./ctx";
import { getSettings, publicUrl } from "./settings";

const NAME = "[\\p{L}\\p{N}_][\\p{L}\\p{N}_. -]*?";
const FALLBACK = `(?:\\|\\s*("[^"{}]*"|'[^'{}]*'|[^{}]*?)\\s*)?`;
const DOUBLE = `\\{\\{\\s*(${NAME})\\s*${FALLBACK}\\}\\}`;
const SINGLE = `\\{\\s*(${NAME})\\s*${FALLBACK}\\}`;
const STRICT = new RegExp(DOUBLE, "gu");
/** Campaign copy also accepts the plain `{Name}` people bring from spreadsheets and mail-merge tools. */
const LENIENT = new RegExp(`${DOUBLE}|${SINGLE}`, "gu");

export type Variables = Record<string, string | undefined>;

export function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/** `First Name`, `first_name` and `FIRST-NAME` are the same variable. */
export function variableKey(name: string): string {
	return name
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}.]+/gu, "_")
		.replace(/^_+|_+$/g, "");
}

/** Everyday words for the built-in fields, used only when the list has no column by that name. */
const SYNONYMS: Record<string, string[]> = {
	name: [
		"이름",
		"성함",
		"성명",
		"고객명",
		"담당자",
		"담당자명",
		"full_name",
		"fullname",
		"first_name",
	],
	first_name: ["firstname", "given_name", "name"],
	last_name: ["lastname", "surname", "성"],
	company: ["회사", "회사명", "기업명", "업체명", "company_name", "organization"],
	email: ["이메일", "메일", "이메일주소", "e_mail", "email_address", "mail"],
};

function lookup(variables: Variables): (name: string) => string | undefined {
	const table = new Map<string, string>();
	for (const [name, value] of Object.entries(variables)) {
		const trimmed = value?.trim();
		if (trimmed) table.set(variableKey(name), trimmed);
	}
	return (name) => {
		const key = variableKey(name);
		const direct = table.get(key);
		if (direct) return direct;
		for (const [field, words] of Object.entries(SYNONYMS)) {
			if (field !== key && !words.includes(key)) continue;
			for (const candidate of [field, ...words]) {
				const value = table.get(candidate);
				if (value) return value;
			}
		}
		return undefined;
	};
}

/** Fills placeholders with an optional `| fallback`. Names with neither value nor fallback land in `missing`. */
export function fill(
	template: string,
	variables: Variables,
	options: { html?: boolean; lenient?: boolean; missing: Set<string> },
): string {
	const get = lookup(variables);
	const out = (value: string) => (options.html ? escapeHtml(value) : value);
	const replace = (part: string) =>
		part.replace(options.lenient ? LENIENT : STRICT, (_all, ...groups: (string | undefined)[]) => {
			const name = groups[0] ?? groups[2] ?? "";
			const fallback = groups[0] ? groups[1] : options.lenient ? groups[3] : undefined;
			const value = get(name);
			if (value) return out(value);
			if (fallback !== undefined) return out(fallback.replace(/^(["'])([\s\S]*)\1$/, "$2"));
			options.missing.add(name.trim());
			return "";
		});
	// CSS braces are not placeholders.
	return options.html
		? template
				.split(/(<style\b[\s\S]*?<\/style>)/i)
				.map((part, i) => (i % 2 ? part : replace(part)))
				.join("")
		: replace(template);
}

export function variablesIn(template: string): string[] {
	return [...template.matchAll(LENIENT)].map((m) => (m[1] ?? m[3] ?? "").trim());
}

/** Swaps placeholders for private-use characters so markup rules can't see or split them. */
function guard(
	template: string,
	lenient: boolean,
): { text: string; restore: (value: string) => string } {
	const slots: string[] = [];
	const text = template
		.replace(/\r\n?/g, "\n")
		.replace(lenient ? LENIENT : STRICT, (match) => `\uE000${slots.push(match) - 1}\uE001`);
	return {
		text,
		restore: (value) => value.replace(/\uE000(\d+)\uE001/g, (_m, i) => slots[Number(i)]),
	};
}

const LINK = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:|\uE000)[^)\s]*)\)/g;

/**
 * Light markup to HTML: paragraphs, line breaks, **bold**, [label](url) and bare links.
 * Runs on the template, before contact data is merged, so a contact's fields can never create markup.
 */
export function markupToHtml(template: string, lenient = false): string {
	const { text, restore } = guard(template, lenient);
	const links: string[] = [];
	const hold = (html: string) => `\uE002${links.push(html) - 1}\uE003`;
	const body = escapeHtml(text)
		.replace(LINK, (_m, label, url) => hold(`<a href="${url}">${label}</a>`))
		.replace(/https?:\/\/[^\s<>\uE002]+[^\s<>\uE002.,!?)]/g, (url) =>
			hold(`<a href="${url}">${url}</a>`),
		)
		.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
	const html = body
		.split(/\n{2,}/)
		.map((block) => `<p style="margin:0 0 1em">${block.trim().replace(/\n/g, "<br>")}</p>`)
		.join("\n")
		.replace(/\uE002(\d+)\uE003/g, (_m, i) => links[Number(i)]);
	return restore(html);
}

export function markupToText(template: string, lenient = false): string {
	const { text, restore } = guard(template, lenient);
	return restore(text.replace(LINK, "$1: $2").replace(/\*\*([^*\n]+)\*\*/g, "$1"));
}

export function htmlToText(html: string): string {
	return html
		.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
		.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, url, label) => {
			const text = label.replace(/<[^>]+>/g, "").trim();
			return !text || text === url ? url : `${text}: ${url}`;
		})
		.replace(/<li\b[^>]*>/gi, "\n- ")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|h[1-6]|tr|ul|ol|table)>/gi, "\n\n")
		.replace(/<[^>]+>/g, "")
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

export interface ComposeInput {
	messageId: string;
	stream: Stream;
	subject: string;
	body: string;
	format: BodyFormat;
	variables: Variables;
	adLabel?: boolean;
	tracking?: { opens: boolean; clicks: boolean };
}

export interface Composed {
	subject: string;
	html: string;
	text: string;
	headers: Record<string, string>;
	missing: string[];
}

export const AD_LABEL = "(광고)";
/** Subject of the opt-out mail; `recordInbound` recognises it when it comes back. */
export const OPT_OUT_SUBJECT = "수신거부";
/** Reserved variable names for lists that carry the subject or body in a column of their own. */
export const ROW_SUBJECT = "_subject";
export const ROW_BODY = "_body";

/** Everything between a template and the bytes a provider receives, for every path that sends mail. */
export function compose(ctx: Ctx, input: ComposeInput): Composed {
	const settings = getSettings(ctx);
	const base = publicUrl(ctx);
	const bulk = input.stream !== "transactional";
	const optOutMailbox = input.variables["sender.reply_to"];
	// Without a public address a hosted link would be dead, so the opt-out becomes a mail to the sender.
	const unsubscribeUrl =
		!settings.publicUrl && optOutMailbox
			? `mailto:${optOutMailbox}?subject=${encodeURIComponent(OPT_OUT_SUBJECT)}`
			: `${base}/u/${ctx.box.sign("unsubscribe", input.messageId)}`;
	const variables: Variables = {
		...input.variables,
		"workspace.company": settings.company,
		"workspace.address": settings.address,
		unsubscribe_url: unsubscribeUrl,
	};
	const missing = new Set<string>();
	// A list may bring its own copy per row; that cell is then the template, not a value inside one.
	const own = (template: string, slot: string) => {
		if (template.trim() !== `{{${slot}}}`) return template;
		if (!input.variables[slot]?.trim()) missing.add(slot === ROW_SUBJECT ? "제목 열" : "본문 열");
		return input.variables[slot] ?? "";
	};
	const lenient = bulk;
	const body = own(input.body, ROW_BODY);

	let subject = headerSafe(fill(own(input.subject, ROW_SUBJECT), variables, { lenient, missing }));
	if (bulk && input.adLabel && !subject.startsWith(AD_LABEL)) subject = `${AD_LABEL} ${subject}`;

	const htmlTemplate = input.format === "html" ? body : markupToHtml(body, lenient);
	let html = fill(htmlTemplate, variables, { html: true, lenient, missing });
	let text =
		input.format === "html"
			? htmlToText(html)
			: fill(markupToText(body, lenient), variables, { lenient, missing });

	if (bulk) {
		// Footer gaps are caught by the launch check, not per recipient.
		const ignored = new Set<string>();
		const footer = fill(markupToHtml(settings.footer), variables, { html: true, missing: ignored });
		const block = `<div style="margin-top:32px;padding-top:12px;border-top:1px solid #e3e5e8;font-size:12px;line-height:1.6;color:#6b7280">${footer}</div>`;
		html = /<\/body>/i.test(html)
			? html.replace(/<\/body>/i, () => `${block}</body>`)
			: html + block;
		text += `\n\n--\n${fill(markupToText(settings.footer), variables, { missing: ignored })}`;
	}

	if (input.tracking?.clicks) {
		html = html.replace(
			/(<a\b[^>]*?\shref=)(["'])(https?:\/\/[^"']+)\2/gi,
			(all, head, quote, url) => {
				const target = url.replace(/&amp;/g, "&");
				if (target.startsWith(unsubscribeUrl)) return all;
				const token = ctx.box.sign("click", JSON.stringify([input.messageId, target]));
				return `${head}${quote}${base}/t/c/${token}${quote}`;
			},
		);
	}
	if (input.tracking?.opens) {
		const pixel = `<img src="${base}/t/o/${ctx.box.sign("open", input.messageId)}" width="1" height="1" alt="" style="display:none">`;
		html = /<\/body>/i.test(html)
			? html.replace(/<\/body>/i, () => `${pixel}</body>`)
			: html + pixel;
	}
	if (!/<html[\s>]/i.test(html)) {
		html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;font-size:15px;line-height:1.65;color:#1a1d21">${html}</body></html>`;
	}

	const headers: Record<string, string> = {};
	// RFC 8058 needs https; a plain http link would make some vendors refuse the whole message.
	if (bulk && unsubscribeUrl.startsWith("https://")) {
		headers["List-Unsubscribe"] = `<${unsubscribeUrl}>`;
		headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
	} else if (bulk && unsubscribeUrl.startsWith("mailto:")) {
		headers["List-Unsubscribe"] = `<${unsubscribeUrl}>`;
	}
	return { subject, html, text, headers, missing: [...missing] };
}
