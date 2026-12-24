import { domainOf, isEmail, isRoleAddress, mailboxProvider, normalizeEmail } from "../lib/email";
import { newId } from "../lib/ids";
import { attrKey, parseCsv } from "../shared/csv";
import { DAY } from "../shared/time";
import type { Contact, ContactStatus, ImportResult } from "../shared/types";
import { type Ctx, UserError, notFound } from "./ctx";
import { blockedReason } from "./suppressions";

export interface ContactRow {
	id: string;
	email: string;
	domain: string;
	first_name: string;
	last_name: string;
	company: string;
	attrs: string;
	status: ContactStatus;
	source: string;
	last_contacted_at: number | null;
	created_at: number;
	tags?: string | null;
	mx_provider?: string | null;
	has_mx?: number | null;
}

const SELECT = `SELECT c.*, d.provider AS mx_provider, d.has_mx,
	(SELECT json_group_array(tag) FROM contact_tags t WHERE t.contact_id = c.id) AS tags
	FROM contacts c LEFT JOIN domains d ON d.domain = c.domain`;

function toContact(row: ContactRow): Contact {
	return {
		id: row.id,
		email: row.email,
		firstName: row.first_name,
		lastName: row.last_name,
		company: row.company,
		attrs: JSON.parse(row.attrs),
		tags: row.tags ? JSON.parse(row.tags) : [],
		status: row.status,
		mailboxProvider: row.mx_provider ?? mailboxProvider(row.domain),
		hasMx: row.has_mx === null || row.has_mx === undefined ? null : Boolean(row.has_mx),
		source: row.source,
		lastContactedAt: row.last_contacted_at,
		createdAt: row.created_at,
	};
}

export interface ContactFilter {
	query?: string;
	tag?: string;
	status?: string;
	limit: number;
	offset: number;
}

type ContactQuery = Pick<ContactFilter, "query" | "tag" | "status">;

function contactWhere(filter: ContactQuery): { clause: string; params: (string | number)[] } {
	const where: string[] = ["1 = 1"];
	const params: (string | number)[] = [];
	if (filter.query?.trim()) {
		const like = `%${filter.query.trim().replace(/[\\%_]/g, "\\$&")}%`;
		where.push(
			"(c.email LIKE ? ESCAPE '\\' OR c.first_name LIKE ? ESCAPE '\\' OR c.last_name LIKE ? ESCAPE '\\' OR c.company LIKE ? ESCAPE '\\')",
		);
		params.push(like, like, like, like);
	}
	if (filter.status) {
		where.push("c.status = ?");
		params.push(filter.status);
	}
	if (filter.tag) {
		where.push("EXISTS (SELECT 1 FROM contact_tags t WHERE t.contact_id = c.id AND t.tag = ?)");
		params.push(filter.tag);
	}
	return { clause: where.join(" AND "), params };
}

export function listContacts(ctx: Ctx, filter: ContactFilter): { items: Contact[]; total: number } {
	const { clause, params } = contactWhere(filter);
	const total = ctx.db.get<{ n: number }>(
		`SELECT COUNT(*) AS n FROM contacts c WHERE ${clause}`,
		...params,
	);
	const rows = ctx.db.all<ContactRow>(
		`${SELECT} WHERE ${clause} ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`,
		...params,
		filter.limit,
		filter.offset,
	);
	return { items: rows.map(toContact), total: total?.n ?? 0 };
}

const csvCell = (value: string) =>
	/[",\n\r\t;]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

/** Everyone picked by hand or by filter, as the CSV the send flow reads. Empty columns are left out. */
export function contactsCsv(
	ctx: Ctx,
	pick: ContactQuery & { ids?: string[] },
): { csv: string; count: number } {
	const { clause, params } = pick.ids
		? { clause: "c.id IN (SELECT value FROM json_each(?))", params: [JSON.stringify(pick.ids)] }
		: contactWhere(pick);
	const people = ctx.db
		.all<ContactRow>(`${SELECT} WHERE ${clause} ORDER BY c.rowid`, ...params)
		.map(toContact);
	const columns: [string, (contact: Contact) => string][] = [
		["Email", (c) => c.email],
		["Name", (c) => c.firstName],
		["성", (c) => c.lastName],
		["회사", (c) => c.company],
		...[...new Set(people.flatMap((c) => Object.keys(c.attrs)))].map(
			(key): [string, (contact: Contact) => string] => [key, (c) => c.attrs[key] ?? ""],
		),
	];
	const used = columns.filter(([name, read]) => name === "Email" || people.some((c) => read(c)));
	const lines = [
		used.map(([name]) => csvCell(name)),
		...people.map((contact) => used.map(([, read]) => csvCell(read(contact)))),
	];
	return { csv: lines.map((line) => line.join(",")).join("\n"), count: people.length };
}

export function getContact(ctx: Ctx, id: string): Contact {
	return toContact(ctx.db.get<ContactRow>(`${SELECT} WHERE c.id = ?`, id) ?? notFound("연락처"));
}

export function listTags(ctx: Ctx): { tag: string; count: number }[] {
	return ctx.db.all(
		"SELECT tag, COUNT(*) AS count FROM contact_tags GROUP BY tag ORDER BY count DESC, tag",
	);
}

/** Every custom field in use, so editors can offer them as merge variables. */
export function listAttrKeys(ctx: Ctx): string[] {
	return ctx.db
		.all<{ key: string }>(
			"SELECT DISTINCT j.key FROM contacts c, json_each(c.attrs) j ORDER BY j.key LIMIT 200",
		)
		.map((row) => row.key);
}

export interface ContactInput {
	email: string;
	firstName?: string;
	lastName?: string;
	company?: string;
	attrs?: Record<string, string>;
	tags?: string[];
}

function setTags(ctx: Ctx, contactId: string, tags: string[]): void {
	for (const tag of tags) {
		const clean = tag.trim();
		if (clean)
			ctx.db.run(
				"INSERT OR IGNORE INTO contact_tags (contact_id, tag) VALUES (?, ?)",
				contactId,
				clean,
			);
	}
}

/** Creates or merges by address. Blank incoming fields never erase what is already known. */
export function upsertContact(
	ctx: Ctx,
	input: ContactInput,
	source: string,
): { id: string; created: boolean } {
	const email = normalizeEmail(input.email);
	if (!isEmail(email)) throw new UserError(`이메일 형식이 올바르지 않습니다: ${input.email}`);
	const now = ctx.now();
	return ctx.db.tx(() => {
		const existing = ctx.db.get<ContactRow>("SELECT * FROM contacts WHERE email = ?", email);
		if (existing) {
			ctx.db.run(
				"UPDATE contacts SET first_name = ?, last_name = ?, company = ?, attrs = ?, updated_at = ? WHERE id = ?",
				input.firstName?.trim() || existing.first_name,
				input.lastName?.trim() || existing.last_name,
				input.company?.trim() || existing.company,
				JSON.stringify({ ...JSON.parse(existing.attrs), ...input.attrs }),
				now,
				existing.id,
			);
			setTags(ctx, existing.id, input.tags ?? []);
			return { id: existing.id, created: false };
		}
		const id = newId("ct", now);
		const suppressed = ctx.db.get<{ reason: string }>(
			"SELECT reason FROM suppressions WHERE kind = 'email' AND value = ?",
			email,
		);
		const status: ContactStatus =
			suppressed === null
				? "active"
				: suppressed.reason === "hard_bounce"
					? "bounced"
					: suppressed.reason === "complaint"
						? "complained"
						: "unsubscribed";
		ctx.db.run(
			`INSERT INTO contacts (id, email, domain, first_name, last_name, company, attrs, status, source, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id,
			email,
			domainOf(email),
			input.firstName?.trim() ?? "",
			input.lastName?.trim() ?? "",
			input.company?.trim() ?? "",
			JSON.stringify(input.attrs ?? {}),
			status,
			source,
			now,
			now,
		);
		setTags(ctx, id, input.tags ?? []);
		return { id, created: true };
	});
}

export function updateContact(ctx: Ctx, id: string, input: Omit<ContactInput, "email">): Contact {
	const row =
		ctx.db.get<ContactRow>("SELECT * FROM contacts WHERE id = ?", id) ?? notFound("연락처");
	ctx.db.tx(() => {
		ctx.db.run(
			"UPDATE contacts SET first_name = ?, last_name = ?, company = ?, attrs = ?, updated_at = ? WHERE id = ?",
			input.firstName?.trim() ?? row.first_name,
			input.lastName?.trim() ?? row.last_name,
			input.company?.trim() ?? row.company,
			input.attrs ? JSON.stringify(input.attrs) : row.attrs,
			ctx.now(),
			id,
		);
		if (input.tags) {
			ctx.db.run("DELETE FROM contact_tags WHERE contact_id = ?", id);
			setTags(ctx, id, input.tags);
		}
	});
	ctx.bus.emit("contacts");
	return getContact(ctx, id);
}

export function bulkContacts(
	ctx: Ctx,
	ids: string[],
	action: { addTag?: string; removeTag?: string; remove?: boolean },
): number {
	const list = JSON.stringify(ids);
	const changed = ctx.db.tx(() => {
		if (action.addTag?.trim()) {
			return ctx.db.run(
				"INSERT OR IGNORE INTO contact_tags (contact_id, tag) SELECT id, ? FROM contacts WHERE id IN (SELECT value FROM json_each(?))",
				action.addTag.trim(),
				list,
			);
		}
		if (action.removeTag) {
			return ctx.db.run(
				"DELETE FROM contact_tags WHERE tag = ? AND contact_id IN (SELECT value FROM json_each(?))",
				action.removeTag,
				list,
			);
		}
		if (action.remove)
			return ctx.db.run("DELETE FROM contacts WHERE id IN (SELECT value FROM json_each(?))", list);
		return 0;
	});
	ctx.bus.emit("contacts");
	return changed;
}

const MX_CONCURRENCY = 24;
const MX_TIMEOUT_MS = 4000;

/** Fills the domain cache. A lookup that fails for network reasons is not evidence of a dead domain. */
export async function checkDomains(ctx: Ctx, domains: string[]): Promise<void> {
	const fresh = ctx.now() - 30 * DAY;
	const queue = [...new Set(domains)].filter(
		(domain) =>
			!ctx.db.get("SELECT 1 FROM domains WHERE domain = ? AND checked_at > ?", domain, fresh),
	);
	const worker = async () => {
		for (let domain = queue.pop(); domain; domain = queue.pop()) {
			let hosts: string[] = [];
			let hasMx: boolean | null = null;
			try {
				hosts = await Promise.race([
					ctx.resolver.mx(domain),
					new Promise<never>((_, reject) =>
						setTimeout(() => reject(new Error("timeout")), MX_TIMEOUT_MS),
					),
				]);
				// RFC 7505: a single "." exchange says the domain refuses all mail.
				hasMx = hosts.some((host) => host && host !== ".");
			} catch (error) {
				const code = (error as { code?: string }).code;
				hasMx = code === "ENOTFOUND" || code === "ENODATA" ? false : null;
			}
			ctx.db.run(
				`INSERT INTO domains (domain, has_mx, provider, checked_at) VALUES (?, ?, ?, ?)
				 ON CONFLICT (domain) DO UPDATE SET has_mx = excluded.has_mx, provider = excluded.provider, checked_at = excluded.checked_at`,
				domain,
				hasMx,
				mailboxProvider(domain, hosts),
				ctx.now(),
			);
		}
	};
	await Promise.all(Array.from({ length: Math.min(MX_CONCURRENCY, queue.length) }, worker));
}

export interface ImportInput {
	csv: string;
	/** One target per column: email, first_name, last_name, company, tags, "" to skip, or a custom field key. */
	mapping: string[];
	hasHeader: boolean;
	tags: string[];
	checkMx: boolean;
}

export async function importContacts(ctx: Ctx, input: ImportInput): Promise<ImportResult> {
	const emailColumn = input.mapping.indexOf("email");
	if (emailColumn < 0) throw new UserError("이메일 열을 지정하세요");
	const rows = parseCsv(input.csv);
	if (input.hasHeader) rows.shift();
	if (rows.length === 0) throw new UserError("가져올 행이 없습니다");

	const result: ImportResult = {
		created: 0,
		updated: 0,
		invalid: [],
		invalidCount: 0,
		duplicates: 0,
		suppressed: 0,
		noMx: 0,
		role: 0,
	};
	const seen = new Set<string>();
	const domains = new Set<string>();
	const reject = (row: number, value: string, reason: string) => {
		result.invalidCount++;
		if (result.invalid.length < 100) result.invalid.push({ row, value, reason });
	};

	const CHUNK = 1000;
	for (let start = 0; start < rows.length; start += CHUNK) {
		ctx.db.tx(() => {
			for (let i = start; i < Math.min(rows.length, start + CHUNK); i++) {
				const cells = rows[i];
				const line = i + 1 + (input.hasHeader ? 1 : 0);
				const email = normalizeEmail(cells[emailColumn] ?? "");
				if (!isEmail(email)) {
					reject(
						line,
						cells[emailColumn] ?? "",
						email ? "이메일 형식이 아닙니다" : "이메일이 비어 있습니다",
					);
					continue;
				}
				if (seen.has(email)) {
					result.duplicates++;
					continue;
				}
				seen.add(email);
				domains.add(domainOf(email));
				const contact: ContactInput = { email, attrs: {}, tags: [...input.tags] };
				input.mapping.forEach((field, column) => {
					const value = cells[column]?.trim();
					// Per-row copy belongs to one send, not to the person.
					if (!field || !value || field === "email" || field.startsWith("_")) return;
					if (field === "first_name") contact.firstName = value;
					else if (field === "last_name") contact.lastName = value;
					else if (field === "company") contact.company = value;
					else if (field === "tags") contact.tags?.push(...value.split(/[,;|]/));
					else if (contact.attrs) contact.attrs[attrKey(field)] = value;
				});
				if (upsertContact(ctx, contact, "import").created) result.created++;
				else result.updated++;
				if (isRoleAddress(email)) result.role++;
				if (blockedReason(ctx, email, "marketing")) result.suppressed++;
			}
		});
		// Let the dispatcher breathe between chunks of a large file.
		await Bun.sleep(0);
	}

	if (input.checkMx) {
		await checkDomains(ctx, [...domains]);
		result.noMx =
			ctx.db.get<{ n: number }>(
				`SELECT COUNT(*) AS n FROM json_each(?) e JOIN contacts c ON c.email = e.value
				 JOIN domains d ON d.domain = c.domain WHERE d.has_mx = 0`,
				JSON.stringify([...seen]),
			)?.n ?? 0;
	}
	ctx.bus.emit("contacts");
	return result;
}

export function contactVariables(row: ContactRow): Record<string, string> {
	const attrs = JSON.parse(row.attrs) as Record<string, string>;
	return {
		...attrs,
		email: row.email,
		first_name: row.first_name,
		last_name: row.last_name,
		name: [row.last_name, row.first_name]
			.filter(Boolean)
			.join(/[가-힣]/.test(row.last_name + row.first_name) ? "" : " "),
		company: row.company,
		domain: row.domain,
	};
}
