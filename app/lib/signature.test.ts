// @vitest-environment jsdom
// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { getSignatureBlock, hasSignatureBlock, replaceSignatureBlock } from "./utils";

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
	it("marks the signature block so it can be found after editor round-trips", () => {
		const html = getSignatureBlock({ signature: { enabled: true, text: "Alex" } });
		expect(html).toContain("data-compose-signature");
	});
});

describe("replaceSignatureBlock", () => {
	const a = getSignatureBlock({ signature: { enabled: true, text: "Ada" } });
	const b = getSignatureBlock({ signature: { enabled: true, text: "Grace" } });
	const editorA = `<div data-compose-signature="1" style="border-top: 1px solid #ccc;"><p>Ada</p></div>`;

	it("swaps the marked block in place, even after the editor re-serialized its markup", () => {
		expect(replaceSignatureBlock(`<p>Hello</p><p><br></p>${a}`, b)).toBe(`<p>Hello</p><p><br></p>${b}`);
		expect(replaceSignatureBlock(`<p>Hello</p>${editorA}`, b)).toBe(`<p>Hello</p>${b}`);
	});

	it("removes the block when the next mailbox has no signature", () => {
		expect(replaceSignatureBlock(`<p>Hello</p><p><br></p>${a}`, "")).toBe("<p>Hello</p><p><br></p>");
	});

	it("is a no-op when the body holds no marked block", () => {
		expect(replaceSignatureBlock("<p>Hello</p>", b)).toBe("<p>Hello</p>");
		expect(replaceSignatureBlock("", b)).toBe("");
	});

	it("handles nested divs inside a signature and literal replacement markup", () => {
		const nested = `<div data-compose-signature="1"><div>Ada</div>Acme</div>`;
		expect(replaceSignatureBlock(`x${nested}y`, "$& $1")).toBe("x$& $1y");
	});

	it("detects whether a body carries the marked block", () => {
		expect(hasSignatureBlock(`<p>Hi</p>${a}`)).toBe(true);
		expect(hasSignatureBlock("<p>Hi</p>")).toBe(false);
	});
});
