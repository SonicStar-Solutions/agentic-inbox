// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/** RFC 2369 / RFC 8058 List-Unsubscribe parsing and URL safety checks. */

export interface UnsubscribeHeaders {
	/** Unsubscribe targets from List-Unsubscribe, in header order (http(s) and mailto). */
	urls: string[];
	/** True when List-Unsubscribe-Post advertises RFC 8058 one-click and an http(s) URL is present. */
	oneClick: boolean;
}

type RawHeader = { key?: unknown; name?: unknown; value?: unknown };

function cleanUrl(raw: string): string {
	return raw.trim().replace(/^<+/, "").replace(/>+$/, "").trim();
}

function isSupportedUrl(url: string): boolean {
	return /^https?:\/\//i.test(url) || /^mailto:/i.test(url);
}

/** Parse postal-mime style header objects ({ key | name, value }). */
export function parseUnsubscribeHeaders(headers: unknown): UnsubscribeHeaders | null {
	if (!Array.isArray(headers)) return null;
	let listValue = "";
	let postValue = "";
	for (const header of headers as RawHeader[]) {
		const name = String(header?.key ?? header?.name ?? "").trim().toLowerCase();
		const value = String(header?.value ?? "");
		if (name === "list-unsubscribe") listValue += (listValue ? ", " : "") + value;
		else if (name === "list-unsubscribe-post") postValue += " " + value;
	}
	if (!listValue.trim()) return null;

	const found: string[] = [];
	const add = (raw: string) => {
		const url = cleanUrl(raw);
		if (isSupportedUrl(url) && !found.includes(url)) found.push(url);
	};
	// Standard form: comma-separated URLs wrapped in angle brackets.
	for (const match of listValue.matchAll(/<([^>]+)>/g)) add(match[1]);
	if (found.length === 0) {
		for (const part of listValue.split(",")) add(part);
	}
	if (found.length === 0) return null;

	const oneClick = /list-unsubscribe\s*=\s*one-click/i.test(postValue) && found.some((u) => /^https?:\/\//i.test(u));
	return { urls: found, oneClick };
}

/** Parse the raw_headers JSON stored on an email row. */
export function parseUnsubscribeFromRaw(rawHeaders: string | null | undefined): UnsubscribeHeaders | null {
	if (!rawHeaders) return null;
	try {
		return parseUnsubscribeHeaders(JSON.parse(rawHeaders));
	} catch {
		return null;
	}
}

/** Only public http(s) hosts may be called by the one-click unsubscribe endpoint. */
export function isAllowedUnsubscribeUrl(raw: string): boolean {
	try {
		const url = new URL(raw);
		if (url.protocol !== "http:" && url.protocol !== "https:") return false;
		const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
		if (!host) return false;
		if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
			return false;
		}
		if (host.includes(":")) {
			if (host === "::1" || host === "::" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return false;
			// IPv4-mapped IPv6 (e.g. [::ffff:127.0.0.1] which URL normalises to ::ffff:7f00:1).
			const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
			if (mappedHex) {
				const hi = parseInt(mappedHex[1], 16);
				const lo = parseInt(mappedHex[2], 16);
				if (isBlockedIPv4(hi >> 8, hi & 0xff, lo >> 8, lo & 0xff)) return false;
			}
			const mappedDotted = host.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
			if (mappedDotted && isBlockedIPv4(Number(mappedDotted[1]), Number(mappedDotted[2]), Number(mappedDotted[3]), Number(mappedDotted[4]))) {
				return false;
			}
			if (/^::(?:0:)*\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return false;
		}
		const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
		if (v4 && isBlockedIPv4(Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4]))) return false;
		return true;
	} catch {
		return false;
	}
}

/** Loopback, private, link-local and unspecified IPv4 ranges. */
function isBlockedIPv4(a: number, b: number, c: number, d: number): boolean {
	if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	return false;
}
