// @vitest-environment jsdom
// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { getSignatureBlock, swapSignatureBlock } from "./utils";

describe("getSignatureBlock (#89)", () => {
	it("is empty when disabled or blank", () => {
		expect(getSignatureBlock(undefined)).toBe("");
		expect(getSignatureBlock({ signature: { enabled: false, text: "Bye" } })).toBe("");
		expect(getSignatureBlock({ signature: { enabled: true, text: "" } })).toBe("");
	});
	it("escapes plain text and keeps its line breaks", () => {
		const html = getSignatureBlock({ signature: { enabled: true, text: "Alex <alex@x.co>\nAcme" } });
		expect(html).toContain("Alex &lt;alex@x.co&gt;\nAcme");
		expect(html).toContain("white-space: pre-wrap");
	});
	it("sanitises an HTML signature", () => {
		const html = getSignatureBlock({ signature: { enabled: true, text: "", html: `<b>Alex</b><script>alert(1)</script>` } });
		expect(html).toContain("<b>Alex</b>");
		expect(html).not.toContain("script");
	});
});

describe("swapSignatureBlock", () => {
	const a = `<div data-sig="a">Ada</div>`;
	const b = `<div data-sig="b">Grace</div>`;

	it("swaps the previous signature block in place", () => {
		expect(swapSignatureBlock(`<p>Hello</p><p><br></p>${a}`, a, b)).toBe(`<p>Hello</p><p><br></p>${b}`);
	});

	it("removes the block when the next mailbox has no signature", () => {
		expect(swapSignatureBlock(`<p>Hello</p><p><br></p>${a}`, a, "")).toBe("<p>Hello</p><p><br></p>");
	});

	it("is a no-op when the previous block was edited or removed", () => {
		expect(swapSignatureBlock("<p>Hello</p><p>Ada (edited)</p>", a, b)).toBe("<p>Hello</p><p>Ada (edited)</p>");
		expect(swapSignatureBlock("<p>Hello</p>", a, b)).toBe("<p>Hello</p>");
	});

	it("never injects a signature into a body that had none", () => {
		expect(swapSignatureBlock("<p>Hello</p>", "", b)).toBe("<p>Hello</p>");
		expect(swapSignatureBlock("", "", b)).toBe("");
	});

	it("inserts replacement markup literally, including dollar sequences", () => {
		expect(swapSignatureBlock(`x${a}`, a, "$& $1")).toBe("x$& $1");
	});
});
