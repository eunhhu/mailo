import { sha256 } from "../lib/crypto";
import { newId, randomToken } from "../lib/ids";
import type { ApiKey } from "../shared/types";
import { type Ctx, UserError, notFound } from "./ctx";

const SELECT =
	"SELECT id, name, prefix, created_at AS createdAt, last_used_at AS lastUsedAt FROM api_keys";

export function listApiKeys(ctx: Ctx): ApiKey[] {
	return ctx.db.all<ApiKey>(`${SELECT} ORDER BY created_at DESC`);
}

/** The full key exists only in this return value; the database keeps its hash. */
export function createApiKey(ctx: Ctx, name: string): ApiKey & { key: string } {
	if (!name.trim()) throw new UserError("키 이름을 입력하세요");
	const key = `mailo_${randomToken(27)}`;
	const id = newId("key", ctx.now());
	ctx.db.run(
		"INSERT INTO api_keys (id, name, prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?)",
		id,
		name.trim(),
		key.slice(0, 12),
		sha256(key),
		ctx.now(),
	);
	return { ...(ctx.db.get<ApiKey>(`${SELECT} WHERE id = ?`, id) as ApiKey), key };
}

export function deleteApiKey(ctx: Ctx, id: string): void {
	if (!ctx.db.run("DELETE FROM api_keys WHERE id = ?", id)) notFound("API 키");
}

export function authenticateKey(ctx: Ctx, header: string | null): string | null {
	const key = header?.match(/^Bearer\s+(mailo_[\w-]+)$/i)?.[1];
	if (!key) return null;
	const row = ctx.db.get<{ id: string }>("SELECT id FROM api_keys WHERE key_hash = ?", sha256(key));
	if (!row) return null;
	ctx.db.run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", ctx.now(), row.id);
	return row.id;
}
