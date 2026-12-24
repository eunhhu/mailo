import { randomBytes } from "node:crypto";

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

function encode(value: bigint, length: number): string {
	let rest = value;
	let out = "";
	for (let i = 0; i < length; i++) {
		out = ALPHABET[Number(rest & 31n)] + out;
		rest >>= 5n;
	}
	return out;
}

/** Time-sortable id such as `msg_01jf…`. Only [a-z0-9_] so it is legal in every provider's tag field. */
export function newId(prefix: string, now = Date.now()): string {
	const random = BigInt(`0x${randomBytes(10).toString("hex")}`);
	return `${prefix}_${encode(BigInt(now), 10)}${encode(random, 16)}`;
}

export function randomToken(bytes = 24): string {
	return randomBytes(bytes).toString("base64url");
}
