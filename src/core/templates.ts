import { newId } from "../lib/ids";
import type { Template } from "../shared/types";
import { type Ctx, UserError, notFound } from "./ctx";

const SELECT = "SELECT id, name, subject, body, format, updated_at AS updatedAt FROM templates";

export function listTemplates(ctx: Ctx): Template[] {
	return ctx.db.all<Template>(`${SELECT} ORDER BY updated_at DESC`);
}

export function saveTemplate(
	ctx: Ctx,
	input: Omit<Template, "id" | "updatedAt"> & { id?: string },
): Template {
	if (!input.name.trim()) throw new UserError("템플릿 이름을 입력하세요");
	const id = input.id ?? newId("tpl", ctx.now());
	ctx.db.run(
		`INSERT INTO templates (id, name, subject, body, format, updated_at) VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET name = excluded.name, subject = excluded.subject, body = excluded.body,
			format = excluded.format, updated_at = excluded.updated_at`,
		id,
		input.name.trim(),
		input.subject,
		input.body,
		input.format,
		ctx.now(),
	);
	return ctx.db.get<Template>(`${SELECT} WHERE id = ?`, id) as Template;
}

export function deleteTemplate(ctx: Ctx, id: string): void {
	if (!ctx.db.run("DELETE FROM templates WHERE id = ?", id)) notFound("템플릿");
}
