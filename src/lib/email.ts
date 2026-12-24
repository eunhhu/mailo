import type { Address } from "../shared/types";

const EMAIL =
	/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function normalizeEmail(value: string): string {
	return value.trim().toLowerCase();
}

export function isEmail(value: string): boolean {
	if (value.length > 254 || value.includes("..")) return false;
	const at = value.indexOf("@");
	return at > 0 && at <= 64 && !value.startsWith(".") && value[at - 1] !== "." && EMAIL.test(value);
}

export function domainOf(email: string): string {
	return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

const ROLE = new Set([
	"abuse",
	"admin",
	"billing",
	"contact",
	"help",
	"hello",
	"info",
	"legal",
	"mail",
	"marketing",
	"no-reply",
	"noreply",
	"office",
	"postmaster",
	"press",
	"privacy",
	"sales",
	"security",
	"spam",
	"support",
	"team",
	"webmaster",
]);

export function isRoleAddress(email: string): boolean {
	return ROLE.has(email.slice(0, email.indexOf("@")).toLowerCase());
}

/** Strips CR/LF so user-supplied text can never open a new header line. */
export function headerSafe(value: string): string {
	return value.replace(/[\r\n\0]+/g, " ").trim();
}

export function encodeWord(value: string): string {
	const text = headerSafe(value);
	if (/^[\x20-\x7e]*$/.test(text)) return text;
	const words: string[] = [];
	let chunk = "";
	for (const char of text) {
		// 45 bytes of UTF-8 becomes 60 base64 characters, which keeps each word under the 75 limit.
		if (Buffer.byteLength(chunk + char) > 45) {
			words.push(chunk);
			chunk = "";
		}
		chunk += char;
	}
	if (chunk) words.push(chunk);
	return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join(" ");
}

/** `"Name" <a@b>`; pass ascii for transports that need the header already encoded. */
export function formatAddress(address: Address, ascii = false): string {
	const name = address.name ? headerSafe(address.name) : "";
	if (!name) return address.email;
	if (ascii && !/^[\x20-\x7e]*$/.test(name)) return `${encodeWord(name)} <${address.email}>`;
	return `"${name.replace(/(["\\])/g, "\\$1")}" <${address.email}>`;
}

export function parseAddress(value: string): Address | null {
	const match = value.match(/^\s*(?:"?([^"<]*)"?\s*)?<([^<>\s]+)>\s*$/);
	const email = normalizeEmail(match ? match[2] : value);
	if (!isEmail(email)) return null;
	const name = match?.[1]?.trim();
	return name ? { email, name } : { email };
}

export function stripAngles(value: string): string {
	return value.trim().replace(/^<|>$/g, "");
}

const CONSUMER: Record<string, string> = {
	"gmail.com": "google",
	"googlemail.com": "google",
	"naver.com": "naver",
	"daum.net": "kakao",
	"hanmail.net": "kakao",
	"kakao.com": "kakao",
	"outlook.com": "microsoft",
	"hotmail.com": "microsoft",
	"live.com": "microsoft",
	"msn.com": "microsoft",
	"yahoo.com": "yahoo",
	"aol.com": "yahoo",
	"icloud.com": "apple",
	"me.com": "apple",
	"mac.com": "apple",
};

const MX: [RegExp, string][] = [
	[/(^|\.)google(mail)?\.com$/, "google"],
	[/\.outlook\.com$/, "microsoft"],
	[/\.(worksmobile|naver)\.com$/, "naver"],
	[/\.(daum\.net|kakao\.com|hanmail\.net)$/, "kakao"],
	[/\.yahoodns\.net$/, "yahoo"],
	[/\.icloud\.com$/, "apple"],
];

/** Who runs the recipient's inbox. Reputation is tracked per mailbox provider, so routes can split on it. */
export function mailboxProvider(domain: string, mxHosts: string[] = []): string {
	if (CONSUMER[domain]) return CONSUMER[domain];
	for (const host of mxHosts) {
		const name = host.toLowerCase().replace(/\.$/, "");
		for (const [pattern, provider] of MX) if (pattern.test(name)) return provider;
	}
	return "other";
}
