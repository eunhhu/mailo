import { domainOf, isEmail, isRoleAddress, normalizeEmail } from "../lib/email";
import { newId } from "../lib/ids";
import { parseCsv } from "../shared/csv";
import { localDay } from "../shared/time";
import type {
	BodyFormat,
	BulkAnalysis,
	BulkRow,
	Campaign,
	CampaignInput,
	Preflight,
} from "../shared/types";
import { getCampaign, launchCampaign, preflight, saveCampaign } from "./campaigns";
import { checkDomains, upsertContact } from "./contacts";
import { type Ctx, UserError } from "./ctx";
import { senderVariables } from "./messages";
import { ROW_BODY, ROW_SUBJECT, compose, variableKey } from "./render";
import { senderRow } from "./senders";
import { getSettings } from "./settings";
import { blockedReason } from "./suppressions";

export interface BulkSource {
	csv: string;
	mapping: string[];
	hasHeader: boolean;
}

export interface BulkContent {
	senderId: string | null;
	stream: "marketing" | "cold";
	subject: string;
	body: string;
	format: BodyFormat;
	adLabel: boolean;
}

const SAMPLE = 50;
export const MAX_ROWS = 100_000;

const FIELDS = new Set([
	"email",
	"first_name",
	"last_name",
	"company",
	"tags",
	ROW_SUBJECT,
	ROW_BODY,
]);

/** A row's values under both the field it maps to and its own column name, so `{이름}` and `{Name}` both work. */
function variablesFor(
	cells: string[],
	mapping: string[],
	headers: string[],
): Record<string, string> {
	const out: Record<string, string> = {};
	mapping.forEach((field, column) => {
		const value = cells[column]?.trim();
		if (!field || !value) return;
		if (!field.startsWith("_") && headers[column]) out[variableKey(headers[column])] ??= value;
		out[FIELDS.has(field) ? field : variableKey(field)] = value;
	});
	const parts = [out.last_name, out.first_name].filter(Boolean);
	if (parts.length) out.name = parts.join(/[가-힣]/.test(parts.join("")) ? "" : " ");
	if (out.email) {
		out.email = normalizeEmail(out.email);
		out.domain = domainOf(out.email);
	}
	return out;
}

/**
 * Dry run of a CSV send: every row gets a verdict and nothing is written.
 * The confirmation screen shows this, and `launchBulk` recomputes it so the numbers can't drift apart.
 */
export function analyzeBulk(
	ctx: Ctx,
	source: BulkSource,
	content: BulkContent | null,
	offset = 0,
	collect?: Map<string, Record<string, string>>,
): BulkAnalysis {
	const emailColumn = source.mapping.indexOf("email");
	if (emailColumn < 0) throw new UserError("이메일 열을 지정하세요");
	const repeated = source.mapping.find((field, i) => field && source.mapping.indexOf(field) !== i);
	if (repeated) throw new UserError(`두 열이 같은 항목(${repeated})에 연결되어 있습니다`);
	const rows = parseCsv(source.csv);
	const headers = source.hasHeader ? (rows.shift() ?? []) : [];
	if (rows.length > MAX_ROWS)
		throw new UserError(`한 번에 ${MAX_ROWS.toLocaleString("ko-KR")}행까지 보낼 수 있습니다`);

	const stream = content?.stream ?? "marketing";
	const sender = content?.senderId ? senderRow(ctx, content.senderId) : null;
	const missing = new Map<string, number>();
	const filled = source.mapping.map(() => 0);
	const seen = new Set<string>();
	const counts = { ready: 0, invalid: 0, duplicate: 0, blocked: 0, incomplete: 0 };
	const problems: BulkRow[] = [];
	const ready: BulkRow[] = [];
	let role = 0;
	let position = 0;

	rows.forEach((cells, i) => {
		const line = i + 1 + (source.hasHeader ? 1 : 0);
		cells.forEach((cell, column) => {
			if (cell && column < filled.length) filled[column]++;
		});
		const raw = cells[emailColumn] ?? "";
		const email = normalizeEmail(raw);
		const report = (status: BulkRow["status"], reason: string) => {
			if (problems.length < 200) problems.push({ line, email: raw, status, reason, variables: {} });
		};
		if (!isEmail(email)) {
			counts.invalid++;
			report("invalid", email ? "이메일 형식이 아닙니다" : "이메일이 비어 있습니다");
			return;
		}
		if (seen.has(email)) {
			counts.duplicate++;
			report("duplicate", "앞에 같은 주소가 있어 한 번만 보냅니다");
			return;
		}
		seen.add(email);
		const blocked = blockedReason(ctx, email, stream);
		if (blocked) {
			counts.blocked++;
			report("blocked", blocked);
			return;
		}
		const variables = variablesFor(cells, source.mapping, headers);
		const row: BulkRow = { line, email, status: "ready", reason: null, variables };
		if (content?.subject || content?.body) {
			const composed = compose(ctx, {
				messageId: "preview",
				stream,
				subject: content.subject,
				body: content.body,
				format: content.format,
				variables: { ...variables, ...(sender ? senderVariables(sender) : {}) },
				adLabel: content.adLabel,
			});
			const gaps = sender
				? composed.missing
				: composed.missing.filter((name) => !name.startsWith("sender."));
			if (gaps.length > 0) {
				counts.incomplete++;
				for (const name of gaps) missing.set(name, (missing.get(name) ?? 0) + 1);
				report("incomplete", `값이 없는 변수: ${gaps.join(", ")}`);
				return;
			}
			if (position >= offset && ready.length < SAMPLE)
				row.preview = { subject: composed.subject, html: composed.html, text: composed.text };
		}
		collect?.set(email, variables);
		if (isRoleAddress(email)) role++;
		counts.ready++;
		if (position++ >= offset && ready.length < SAMPLE) ready.push(row);
	});

	return {
		total: rows.length,
		...counts,
		role,
		columns: source.mapping.map((field, i) => ({
			header: headers[i] ?? `${i + 1}열`,
			field,
			filled: filled[i],
			samples: rows
				.slice(0, 200)
				.map((cells) => cells[i] ?? "")
				.filter(Boolean)
				.slice(0, 3),
		})),
		missing: [...missing]
			.map(([name, count]) => ({ name, count }))
			.sort((a, b) => b.count - a.count),
		rows: ready,
		problems,
	};
}

export interface BulkLaunch extends BulkSource, BulkContent {
	name: string;
	window: CampaignInput["window"];
	pacing: CampaignInput["pacing"];
	/** The number the operator saw and agreed to. */
	confirmed: number;
	checkMx: boolean;
}

/** Imports the list under its own tag and starts a campaign for exactly those people. */
export async function launchBulk(ctx: Ctx, input: BulkLaunch): Promise<Campaign> {
	if (!input.senderId) throw new UserError("발신 주소를 고르세요");
	const recipients = new Map<string, Record<string, string>>();
	const analysis = analyzeBulk(ctx, input, input, 0, recipients);
	if (analysis.ready === 0) throw new UserError("보낼 수 있는 행이 없습니다", 422);
	if (analysis.ready !== input.confirmed) {
		throw new UserError(
			`확인한 인원(${input.confirmed}명)과 지금 보낼 인원(${analysis.ready}명)이 다릅니다. 명단을 다시 확인하세요`,
			409,
		);
	}
	const settings = getSettings(ctx);
	const name = input.name.trim() || "CSV 발송";
	const id = newId("", ctx.now()).slice(-4);
	const tag = `${name} ${localDay(ctx.now(), settings.timezone)} #${id}`;
	const campaign: CampaignInput = {
		name,
		stream: input.stream,
		senderIds: [input.senderId],
		audience: { tags: [tag], excludeTags: [], skipBusy: false, quietDays: 0 },
		window: input.window,
		pacing: input.pacing,
		tracking: { opens: false, clicks: false },
		guard: settings.guard,
		adLabel: input.adLabel,
		stopOnReply: true,
		startAt: null,
		steps: [
			{
				id: "",
				delayMinutes: 0,
				condition: "always",
				sameThread: false,
				variants: [
					{ id: "", subject: input.subject, body: input.body, format: input.format, weight: 1 },
				],
			},
		],
	};

	// Everything that can refuse the launch is checked before a contact is written.
	const blocker = preflight(ctx, campaign, null, true).items.find(
		(item) => item.level === "error" && item.code !== "audience",
	);
	if (blocker) throw new UserError(`${blocker.title}. ${blocker.detail}`, 422);

	const lines = [...recipients].map(([email, v]) => ({ email, v }));
	// Extra columns stay with the person too, so picking them again later brings the same variables.
	const extras = input.mapping.filter((field) => field && !FIELDS.has(field)).map(variableKey);
	const CHUNK = 1000;
	for (let start = 0; start < lines.length; start += CHUNK) {
		ctx.db.tx(() => {
			for (const { email, v } of lines.slice(start, start + CHUNK)) {
				const contact = {
					email,
					firstName: v.first_name,
					lastName: v.last_name,
					company: v.company,
					attrs: Object.fromEntries(extras.flatMap((key) => (v[key] ? [[key, v[key]]] : []))),
					tags: [tag],
				};
				upsertContact(ctx, contact, "csv");
			}
		});
		await Bun.sleep(0);
	}
	if (input.checkMx)
		await checkDomains(
			ctx,
			lines.map(({ email }) => domainOf(email)),
		);

	// Enrolling and pinning each row's values is one step: the worker must never see one without the other.
	return ctx.db.tx(() => {
		const draft = saveCampaign(ctx, campaign);
		launchCampaign(ctx, draft.id, true);
		// People go out in the order of their rows, so each is due a tick after the one above.
		const first = ctx.now() - lines.length;
		for (const [i, { email, v }] of lines.entries()) {
			ctx.db.run(
				"UPDATE enrollments SET variables = ?, next_run_at = ? WHERE campaign_id = ? AND contact_id = (SELECT id FROM contacts WHERE email = ?)",
				JSON.stringify(v),
				first + i,
				draft.id,
				email,
			);
		}
		return getCampaign(ctx, draft.id);
	});
}

/** What stands between this CSV and a launch, for the confirmation screen. */
export function preflightBulk(
	ctx: Ctx,
	input: Pick<
		BulkLaunch,
		"senderId" | "stream" | "subject" | "body" | "format" | "adLabel" | "window" | "pacing"
	>,
): Preflight {
	const result = preflight(
		ctx,
		{
			name: "",
			stream: input.stream,
			senderIds: input.senderId ? [input.senderId] : [],
			audience: { tags: [""], excludeTags: [], skipBusy: false, quietDays: 0 },
			window: input.window,
			pacing: input.pacing,
			tracking: { opens: false, clicks: false },
			guard: getSettings(ctx).guard,
			adLabel: input.adLabel,
			stopOnReply: true,
			startAt: null,
			steps: [
				{
					id: "bulk",
					delayMinutes: 0,
					condition: "always",
					sameThread: false,
					variants: [
						{
							id: "bulk",
							subject: input.subject,
							body: input.body,
							format: input.format,
							weight: 1,
						},
					],
				},
			],
		},
		null,
		true,
	);
	const items = result.items.filter((item) => item.code !== "audience");
	return { ...result, items, ok: !items.some((item) => item.level === "error") };
}
