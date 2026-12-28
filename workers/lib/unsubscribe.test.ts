// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { isAllowedUnsubscribeUrl, parseUnsubscribeFromRaw, parseUnsubscribeHeaders } from "./unsubscribe";

describe("parseUnsubscribeHeaders", () => {
	it("parses angle-bracketed http and mailto targets and detects one-click", () => {
		const info = parseUnsubscribeHeaders([
			{ key: "List-Unsubscribe", value: "<https://lists.example.com/u/1>, <mailto:leave@lists.example.com>" },
			{ key: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
		]);
		expect(info).toEqual({
			urls: ["https://lists.example.com/u/1", "mailto:leave@lists.example.com"],
			oneClick: true,
		});
	});

	it("accepts {name, value} headers and bare URLs", () => {
		const info = parseUnsubscribeHeaders([
			{ name: "list-unsubscribe", value: "https://lists.example.com/unsub" },
		]);
		expect(info).toEqual({ urls: ["https://lists.example.com/unsub"], oneClick: false });
	});

	it("requires an http(s) URL for one-click and ignores unsupported schemes", () => {
		expect(
			parseUnsubscribeHeaders([
				{ key: "List-Unsubscribe", value: "<mailto:leave@example.com>" },
				{ key: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
			]),
		).toEqual({ urls: ["mailto:leave@example.com"], oneClick: false });
		expect(
			parseUnsubscribeHeaders([{ key: "List-Unsubscribe", value: "<javascript:alert(1)>" }]),
		).toBeNull();
	});

	it("returns null when the header is missing or raw headers are malformed", () => {
		expect(parseUnsubscribeHeaders([{ key: "Subject", value: "Hi" }])).toBeNull();
		expect(parseUnsubscribeHeaders(null)).toBeNull();
		expect(parseUnsubscribeFromRaw("{not json")).toBeNull();
		expect(parseUnsubscribeFromRaw(JSON.stringify([{ key: "List-Unsubscribe", value: "<https://example.com/u>" }]))?.urls).toEqual([
			"https://example.com/u",
		]);
	});
});

describe("isAllowedUnsubscribeUrl", () => {
	it("allows public http(s) hosts", () => {
		expect(isAllowedUnsubscribeUrl("https://lists.example.com/unsub")).toBe(true);
		expect(isAllowedUnsubscribeUrl("http://example.com/u")).toBe(true);
	});

	it("blocks non-http schemes' link targets", () => {
		expect(isAllowedUnsubscribeUrl("mailto:leave@example.com")).toBe(false);
		expect(isAllowedUnsubscribeUrl("javascript:alert(1)")).toBe(false);
		expect(isAllowedUnsubscribeUrl("ftp://example.com/u")).toBe(false);
	});

	it("blocks localhost, internal names and private/link-local IPs", () => {
		for (const url of [
			"http://localhost/u",
			"http://foo.localhost/u",
			"http://printer.local/u",
			"http://service.internal/u",
			"http://127.0.0.1/u",
			"http://10.0.0.5/u",
			"http://172.16.4.2/u",
			"http://192.168.1.1/u",
			"http://169.254.169.254/latest/meta-data",
			"http://[::1]/u",
			"http://[fd00::1]/u",
			"http://[::ffff:127.0.0.1]/u",
			"http://[::ffff:10.0.0.1]/u",
			"http://[::ffff:172.16.0.1]/u",
			"http://[::ffff:192.168.1.1]/u",
			"http://[::ffff:169.254.169.254]/latest/meta-data",
			"not a url",
		]) {
			expect(isAllowedUnsubscribeUrl(url), url).toBe(false);
		}
	});

	it("allows an IPv4-mapped IPv6 literal that points at a public address", () => {
		expect(isAllowedUnsubscribeUrl("http://[::ffff:8.8.8.8]/u")).toBe(true);
	});
});
