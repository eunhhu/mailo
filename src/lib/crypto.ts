import {
	createCipheriv,
	createDecipheriv,
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function sha256(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
	const left = createHash("sha256").update(a).digest();
	const right = createHash("sha256").update(b).digest();
	return timingSafeEqual(left, right);
}

/** Encrypts provider credentials at rest and signs public links. */
export class SecretBox {
	private readonly encryptionKey: Buffer;
	private readonly signingKey: Buffer;

	constructor(master: Buffer) {
		this.encryptionKey = createHmac("sha256", master).update("mailo:encrypt").digest();
		this.signingKey = createHmac("sha256", master).update("mailo:sign").digest();
	}

	seal(value: unknown): string {
		const iv = randomBytes(12);
		const cipher = createCipheriv("aes-256-gcm", this.encryptionKey, iv);
		const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
		return `v1.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
	}

	open<T>(sealed: string): T {
		const raw = Buffer.from(sealed.slice(3), "base64");
		const decipher = createDecipheriv("aes-256-gcm", this.encryptionKey, raw.subarray(0, 12));
		decipher.setAuthTag(raw.subarray(12, 28));
		const text = decipher.update(raw.subarray(28), undefined, "utf8") + decipher.final("utf8");
		return JSON.parse(text) as T;
	}

	/** `payload.signature`; the purpose keeps an open-pixel token from working as an unsubscribe token. */
	sign(purpose: string, payload: string): string {
		const body = Buffer.from(payload).toString("base64url");
		return `${body}.${this.mac(purpose, body)}`;
	}

	unsign(purpose: string, token: string): string | null {
		const dot = token.lastIndexOf(".");
		if (dot <= 0) return null;
		const body = token.slice(0, dot);
		if (!safeEqual(token.slice(dot + 1), this.mac(purpose, body))) return null;
		return Buffer.from(body, "base64url").toString("utf8");
	}

	private mac(purpose: string, body: string): string {
		return createHmac("sha256", this.signingKey)
			.update(`${purpose}:${body}`)
			.digest()
			.subarray(0, 16)
			.toString("base64url");
	}
}

export function loadMasterKey(dataDir: string, override?: string): Buffer {
	if (override) return createHash("sha256").update(override).digest();
	const file = join(dataDir, "master.key");
	if (!existsSync(file)) {
		writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
		chmodSync(file, 0o600);
	}
	return Buffer.from(readFileSync(file, "utf8").trim(), "hex");
}
