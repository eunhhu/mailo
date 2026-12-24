import { inspectCsv } from "@shared/csv";
import type { BodyFormat, BulkAnalysis, Campaign } from "@shared/types";
import { createStore, reconcile } from "solid-js/store";
import { at } from "../../lib/format";
import { customKey, remap } from "../../parts/MappingTable";

export type StepNo = 1 | 2 | 3 | 4;

export interface Draft {
	step: StepNo;
	fileName: string;
	csv: string;
	hasHeader: boolean;
	headers: string[];
	mapping: string[];
	/** First rows, used for live previews while a very large list stays put. */
	sample: string;
	subject: string;
	body: string;
	format: BodyFormat;
	connectionId: string | null;
	senderId: string | null;
	stream: "marketing" | "cold";
	adLabel: boolean | null;
	timing: "now" | "window";
	days: number[];
	start: string;
	end: string;
	dailyLimit: string;
	/** Seconds between mails; zero sends in batches. */
	gap: number;
	jitter: number;
	name: string;
	checkMx: boolean;
}

const EMPTY: Draft = {
	step: 1,
	fileName: "",
	csv: "",
	hasHeader: true,
	headers: [],
	mapping: [],
	sample: "",
	subject: "",
	body: "",
	format: "text",
	connectionId: null,
	senderId: null,
	stream: "marketing",
	adLabel: null,
	timing: "now",
	days: [1, 2, 3, 4, 5],
	start: "09:00",
	end: "18:00",
	dailyLimit: "",
	gap: 0,
	jitter: 0,
	name: "",
	checkMx: true,
};

/** Lives outside the page, so a detour to add a domain or a key doesn't lose the list. */
export const [draft, setDraft] = createStore<Draft>({ ...EMPTY });

export function resetDraft(): void {
	setDraft(reconcile({ ...EMPTY }));
}

/** Swaps the people and keeps everything else, so the same mail can go to another list. */
export function clearList(): void {
	setDraft({ step: 1, csv: "", sample: "", fileName: "", headers: [], mapping: [], name: "" });
}

/** Starts a new send with the copy, the sender and the pace of an earlier one. */
export function reuse(campaign: Campaign): void {
	const mail = campaign.steps[0]?.variants[0];
	const own = (text: string | undefined) =>
		text && !/^\{\{_(subject|body)\}\}$/.test(text) ? text : "";
	resetDraft();
	setDraft({
		subject: own(mail?.subject),
		body: own(mail?.body),
		format: mail?.format ?? "text",
		senderId: campaign.senderIds[0] ?? null,
		stream: campaign.stream,
		adLabel: campaign.adLabel,
		timing: campaign.window.days.length > 0 ? "window" : "now",
		days: campaign.window.days.length > 0 ? [...campaign.window.days] : [...EMPTY.days],
		start: campaign.window.start,
		end: campaign.window.end,
		dailyLimit: campaign.pacing.dailyLimit ? String(campaign.pacing.dailyLimit) : "",
		gap: campaign.pacing.gapSeconds,
		jitter: campaign.pacing.jitterSeconds,
	});
}

const LARGE = 1_000_000;
const quote = (cell: string) => `"${cell.replace(/"/g, '""')}"`;

export function loadCsv(text: string, fileName: string): string | null {
	const layout = inspectCsv(text);
	if (layout.rows.length === 0)
		return "행이 없습니다. 이름과 이메일이 한 줄에 하나씩 들어 있어야 합니다";
	const lines = layout.hasHeader ? [layout.headers, ...layout.rows] : layout.rows;
	setDraft({
		fileName,
		csv: text,
		hasHeader: layout.hasHeader,
		headers: layout.headers,
		mapping: layout.mapping,
		sample: text.length > LARGE ? lines.map((row) => row.map(quote).join(",")).join("\n") : text,
		name: draft.name || fileName.replace(/\.[^.]+$/, "") || `직접 입력 ${at(Date.now())}`,
	});
	return null;
}

/** Guesses that stay true whether or not the first line is a header. */
const KEPT = new Set(["email", "first_name", "last_name", "company"]);

export function setHeader(on: boolean): void {
	const layout = inspectCsv(draft.csv);
	if (layout.hasHeader === on) {
		setDraft({ hasHeader: on, headers: layout.headers, mapping: layout.mapping });
		return;
	}
	const width = layout.headers.length;
	// The operator overrides the guess: keep the recognised columns, name the rest after the first row or by position.
	const first = inspectCsv(draft.csv, 1);
	const cells = on ? (first.hasHeader ? first.headers : (first.rows[0] ?? [])) : [];
	const headers = Array.from({ length: width }, (_, i) => cells[i] || `${i + 1}열`);
	setDraft({
		hasHeader: on,
		headers,
		mapping: headers.map((header, i) =>
			KEPT.has(layout.mapping[i]) ? layout.mapping[i] : customKey(header, i, on),
		),
	});
}

export function mapColumn(index: number, field: string): void {
	setDraft("mapping", remap([...draft.mapping], draft.headers, index, field, draft.hasHeader));
}

/** Turns a column that carried the subject or body back into an ordinary variable. */
export function releaseColumn(field: string): void {
	const index = draft.mapping.indexOf(field);
	if (index >= 0) mapColumn(index, customKey(draft.headers[index], index, draft.hasHeader));
}

const PLAIN = /^[\p{L}\p{N}_][\p{L}\p{N}_. -]*$/u;
const FIELD_NAME: Record<string, string> = {
	email: "Email",
	first_name: "Name",
	last_name: "성",
	company: "회사",
};

/** What to type in the template to get this column. */
export function token(index: number): string | null {
	const field = draft.mapping[index];
	if (!field || field.startsWith("_")) return null;
	const header = draft.headers[index]?.trim() ?? "";
	if (draft.hasHeader && PLAIN.test(header)) return `{${header}}`;
	return `{${FIELD_NAME[field] ?? field}}`;
}

export const rowSubject = () => draft.mapping.includes("_subject");
export const rowBody = () => draft.mapping.includes("_body");

export function source(full: boolean) {
	return {
		csv: full ? draft.csv : draft.sample,
		mapping: [...draft.mapping],
		hasHeader: draft.hasHeader,
	};
}

export function content(adLabelDefault: boolean) {
	return {
		senderId: draft.senderId,
		stream: draft.stream,
		subject: rowSubject() ? "{{_subject}}" : draft.subject,
		body: rowBody() ? "{{_body}}" : draft.body,
		format: draft.format,
		adLabel: draft.adLabel ?? adLabelDefault,
	};
}

export function delivery(timezone: string) {
	const limit = Number.parseInt(draft.dailyLimit, 10);
	return {
		window: {
			timezone,
			days: draft.timing === "now" ? [] : [...draft.days].sort(),
			start: draft.start,
			end: draft.end,
		},
		pacing: {
			dailyLimit: limit > 0 ? limit : null,
			gapSeconds: draft.gap,
			jitterSeconds: draft.jitter,
		},
	};
}

export const isLarge = () => draft.csv.length > LARGE;

export const excludedCount = (a: BulkAnalysis) =>
	a.invalid + a.duplicate + a.blocked + a.incomplete;

/** Korean Excel saves CSV as EUC-KR; a strict UTF-8 pass tells the two apart. */
export async function readText(file: File): Promise<string> {
	const bytes = await file.arrayBuffer();
	const head = new Uint8Array(bytes.slice(0, 4));
	if (head[0] === 0x50 && head[1] === 0x4b)
		throw new Error(
			"엑셀 파일은 읽을 수 없습니다. 엑셀에서 ‘CSV UTF-8(쉼표로 분리)’로 저장해 올려 주세요",
		);
	if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return new TextDecoder("euc-kr").decode(bytes);
	}
}
