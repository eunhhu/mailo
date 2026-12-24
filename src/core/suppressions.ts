import { domainOf, isEmail, normalizeEmail } from "../lib/email";
import { newId } from "../lib/ids";
import type { ContactStatus, Stream, Suppression, SuppressionReason } from "../shared/types";
import { type Ctx, UserError, notFound } from "./ctx";

interface Row {
	id: string;
	kind: "email" | "domain";
	value: string;
	reason: SuppressionReason;
	source: string;
	created_at: number;
}

const REASON_LABEL: Record<SuppressionReason, string> = {
	unsubscribe: "수신거부한 주소입니다",
	hard_bounce: "존재하지 않는 주소로 확인되었습니다",
	complaint: "스팸으로 신고한 주소입니다",
	manual: "차단 목록에 있습니다",
};

/**
 * The one gate every message passes right before it leaves.
 * An opt-out stops bulk mail but not receipts and password resets; the other reasons stop everything.
 */
export function blockedReason(ctx: Ctx, email: string, stream: Stream): string | null {
	const rows = ctx.db.all<{ reason: SuppressionReason }>(
		"SELECT reason FROM suppressions WHERE (kind = 'email' AND value = ?) OR (kind = 'domain' AND value = ?)",
		email,
		domainOf(email),
	);
	const hit = rows.find((row) => stream !== "transactional" || row.reason !== "unsubscribe");
	return hit ? REASON_LABEL[hit.reason] : null;
}

const CONTACT_STATUS: Record<SuppressionReason, ContactStatus> = {
	unsubscribe: "unsubscribed",
	hard_bounce: "bounced",
	complaint: "complained",
	manual: "unsubscribed",
};

const SEVERITY: SuppressionReason[] = ["unsubscribe", "manual", "hard_bounce", "complaint"];

export function suppress(
	ctx: Ctx,
	target: string,
	reason: SuppressionReason,
	source: string,
): void {
	const value = normalizeEmail(target).replace(/^@/, "");
	const kind = value.includes("@") ? "email" : "domain";
	ctx.db.tx(() => {
		const existing = ctx.db.get<Row>(
			"SELECT * FROM suppressions WHERE kind = ? AND value = ?",
			kind,
			value,
		);
		if (!existing) {
			ctx.db.run(
				"INSERT INTO suppressions (id, kind, value, reason, source, created_at) VALUES (?, ?, ?, ?, ?, ?)",
				newId("sup", ctx.now()),
				kind,
				value,
				reason,
				source,
				ctx.now(),
			);
		} else if (SEVERITY.indexOf(reason) > SEVERITY.indexOf(existing.reason)) {
			ctx.db.run(
				"UPDATE suppressions SET reason = ?, source = ? WHERE id = ?",
				reason,
				source,
				existing.id,
			);
		}
		if (kind === "email") {
			ctx.db.run(
				"UPDATE contacts SET status = ?, updated_at = ? WHERE email = ?",
				CONTACT_STATUS[reason],
				ctx.now(),
				value,
			);
			const ended = reason === "hard_bounce" ? "bounced" : "unsubscribed";
			ctx.db.run(
				`UPDATE enrollments SET status = ?, next_run_at = NULL, updated_at = ?
				 WHERE status IN ('active', 'waiting') AND contact_id = (SELECT id FROM contacts WHERE email = ?)`,
				ended,
				ctx.now(),
				value,
			);
		}
	});
	ctx.bus.emit("contacts");
}

export function addSuppressions(
	ctx: Ctx,
	values: string[],
	source = "manual",
): { added: number; invalid: string[] } {
	const invalid: string[] = [];
	let added = 0;
	ctx.db.tx(() => {
		for (const raw of values) {
			const value = normalizeEmail(raw).replace(/^@/, "");
			if (!value) continue;
			const valid = value.includes("@") ? isEmail(value) : isEmail(`a@${value}`);
			if (!valid) {
				invalid.push(raw);
				continue;
			}
			suppress(ctx, value, "manual", source);
			added++;
		}
	});
	return { added, invalid };
}

export function listSuppressions(
	ctx: Ctx,
	query: string,
	limit: number,
	offset: number,
): { items: Suppression[]; total: number } {
	const like = `%${query
		.trim()
		.toLowerCase()
		.replace(/[\\%_]/g, "\\$&")}%`;
	const total = ctx.db.get<{ n: number }>(
		"SELECT COUNT(*) AS n FROM suppressions WHERE value LIKE ? ESCAPE '\\'",
		like,
	);
	const rows = ctx.db.all<Row>(
		"SELECT * FROM suppressions WHERE value LIKE ? ESCAPE '\\' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
		like,
		limit,
		offset,
	);
	return {
		total: total?.n ?? 0,
		items: rows.map(({ created_at, ...row }) => ({ ...row, createdAt: created_at })),
	};
}

export function removeSuppression(ctx: Ctx, id: string): void {
	const row =
		ctx.db.get<Row>("SELECT * FROM suppressions WHERE id = ?", id) ?? notFound("차단 항목");
	if (row.reason === "complaint") throw new UserError("스팸으로 신고한 주소는 해제할 수 없습니다");
	ctx.db.tx(() => {
		ctx.db.run("DELETE FROM suppressions WHERE id = ?", id);
		if (row.kind === "email")
			ctx.db.run(
				"UPDATE contacts SET status = 'active', updated_at = ? WHERE email = ?",
				ctx.now(),
				row.value,
			);
	});
	ctx.bus.emit("contacts");
}
