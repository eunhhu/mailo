import { randomInt } from "node:crypto";
import { safeEqual, sha256 } from "../lib/crypto";
import { newId, randomToken } from "../lib/ids";
import { DAY, MINUTE } from "../shared/time";
import { type Ctx, UserError } from "./ctx";

const SESSION_MS = 30 * DAY;

interface UserRow {
	id: string;
	username: string;
	password_hash: string;
}

/** Fixed-window limiter for guessing attacks on login, setup and API keys. */
export class Limiter {
	private readonly hits = new Map<string, { count: number; resetAt: number }>();

	constructor(
		private readonly max: number,
		private readonly windowMs: number,
	) {}

	check(key: string, now: number): boolean {
		if (this.hits.size > 10_000) {
			for (const [k, hit] of this.hits) if (hit.resetAt <= now) this.hits.delete(k);
		}
		const hit = this.hits.get(key);
		if (!hit || hit.resetAt <= now) {
			this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
			return true;
		}
		hit.count++;
		return hit.count <= this.max;
	}
}

export class Auth {
	/** Printed to the server log on first run, so only whoever started the server can claim it. */
	readonly setupCode: string;
	private readonly limiter = new Limiter(10, 5 * MINUTE);
	private dummyHash: string | null = null;

	constructor(private readonly ctx: Ctx) {
		this.setupCode = String(randomInt(0, 1_000_000)).padStart(6, "0");
	}

	configured(): boolean {
		return this.ctx.db.get("SELECT 1 FROM users LIMIT 1") !== null;
	}

	async setup(code: string, username: string, password: string): Promise<string> {
		if (this.configured()) throw new UserError("이미 계정이 있습니다", 409);
		this.throttle("setup");
		if (!safeEqual(code.trim(), this.setupCode))
			throw new UserError("설정 코드가 맞지 않습니다. 서버 로그를 확인하세요", 403);
		validate(username, password);
		const hash = await Bun.password.hash(password);
		const id = newId("usr", this.ctx.now());
		this.ctx.db.tx(() => {
			if (this.configured()) throw new UserError("이미 계정이 있습니다", 409);
			this.insertUser(id, username.trim(), hash);
		});
		return this.createSession(id);
	}

	async login(username: string, password: string): Promise<string> {
		this.throttle(`login:${username.trim().toLowerCase()}`);
		const user = this.ctx.db.get<UserRow>(
			"SELECT * FROM users WHERE username = ?",
			username.trim(),
		);
		// Hash something either way, or response time reveals which usernames exist.
		this.dummyHash ??= await Bun.password.hash(randomToken());
		const ok = await Bun.password.verify(password, user?.password_hash ?? this.dummyHash);
		if (!user || !ok) throw new UserError("아이디 또는 비밀번호가 맞지 않습니다", 401);
		return this.createSession(user.id);
	}

	session(token: string | undefined): UserRow | null {
		if (!token) return null;
		return this.ctx.db.get<UserRow>(
			"SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
			sha256(token),
			this.ctx.now(),
		);
	}

	logout(token: string | undefined): void {
		if (token) this.ctx.db.run("DELETE FROM sessions WHERE token_hash = ?", sha256(token));
	}

	async changePassword(user: UserRow, current: string, next: string): Promise<string> {
		this.throttle(`login:${user.username.toLowerCase()}`);
		if (!(await Bun.password.verify(current, user.password_hash)))
			throw new UserError("현재 비밀번호가 맞지 않습니다", 403);
		await this.setPassword(user.username, next);
		return this.createSession(user.id);
	}

	/** Also signs out every session, since a reset usually means the old password leaked. */
	async setPassword(username: string, password: string): Promise<boolean> {
		validate(username, password);
		const hash = await Bun.password.hash(password);
		return this.ctx.db.tx(() => {
			const user = this.ctx.db.get<UserRow>("SELECT * FROM users WHERE username = ?", username);
			if (!user) return false;
			this.ctx.db.run(
				"UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
				hash,
				this.ctx.now(),
				user.id,
			);
			this.ctx.db.run("DELETE FROM sessions WHERE user_id = ?", user.id);
			return true;
		});
	}

	private insertUser(id: string, username: string, hash: string): void {
		const now = this.ctx.now();
		this.ctx.db.run(
			"INSERT INTO users (id, username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
			id,
			username,
			hash,
			now,
			now,
		);
	}

	private createSession(userId: string): string {
		const token = randomToken(32);
		const now = this.ctx.now();
		this.ctx.db.run("DELETE FROM sessions WHERE expires_at <= ?", now);
		this.ctx.db.run(
			"INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
			sha256(token),
			userId,
			now,
			now + SESSION_MS,
		);
		return token;
	}

	private throttle(key: string): void {
		if (!this.limiter.check(key, this.ctx.now()))
			throw new UserError("시도가 너무 많습니다. 5분 뒤에 다시 시도하세요", 429);
	}
}

function validate(username: string, password: string): void {
	if (!/^[\p{L}\p{N}._@-]{2,64}$/u.test(username.trim()))
		throw new UserError("아이디는 2자 이상의 글자, 숫자, . _ - 로 정하세요");
	if (password.length < 10) throw new UserError("비밀번호는 10자 이상이어야 합니다");
	if (password.length > 256) throw new UserError("비밀번호가 너무 깁니다");
}

export const SESSION_MAX_AGE = SESSION_MS / 1000;
