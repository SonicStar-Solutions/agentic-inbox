// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import {
	applyRewriteIfUnchanged,
	applyRewriteToBody,
	composeBodyToPlainText,
	draftTextForRewrite,
	plainTextToComposeHtml,
	splitComposeBody,
} from "./ai-rewrite";

const signature = '<div style="border-top: 1px solid #ccc; margin-top: 16px; padding-top: 12px;">Alice<br>Acme</div>';
const quote = '<br><blockquote style="border-left: 2px solid #ccc; margin: 0; padding-left: 1em; color: #666;">On Monday, Bob wrote:<br><br>Original text</blockquote>';
const forward = '<br><div style="border: 1px solid #ddd; padding: 1em; background-color: #f9f9f9; margin: 1em 0;"><strong>Forwarded message:</strong><br>From: Bob</div>';

describe("splitComposeBody", () => {
	it("keeps the user's own text as the editable part for a fresh message", () => {
		expect(splitComposeBody("<p>Hello there</p>")).toEqual({ editableHtml: "<p>Hello there</p>", suffixHtml: "" });
	});

	it("separates the signature and quoted reply from the user's reply text", () => {
		const body = `<p>Thanks, sounds good</p>${signature}${quote}`;
		const parts = splitComposeBody(body);
		expect(parts.editableHtml).toBe("<p>Thanks, sounds good</p>");
		expect(parts.suffixHtml).toBe(`${signature}${quote}`);
	});

	it("separates the signature and forwarded block for a forward", () => {
		const body = `<p>FYI see below</p>${signature}${forward}`;
		const parts = splitComposeBody(body);
		expect(parts.editableHtml).toBe("<p>FYI see below</p>");
		expect(parts.suffixHtml).toBe(`${signature}${forward}`);
	});
});

describe("composeBodyToPlainText", () => {
	it("converts paragraphs and line breaks to readable text", () => {
		expect(composeBodyToPlainText("<p>Hello Bob,</p><p>Can you send the <strong>invoice</strong>?<br>Thanks</p>")).toBe(
			"Hello Bob,\n\nCan you send the invoice?\nThanks",
		);
	});

	it("ignores an empty compose body and decodes entities", () => {
		expect(composeBodyToPlainText("<p><br></p>")).toBe("");
		expect(composeBodyToPlainText("<p>Tom &amp; Jerry &lt;3</p>")).toBe("Tom & Jerry <3");
	});
});

describe("plainTextToComposeHtml", () => {
	it("wraps paragraphs and escapes HTML", () => {
		expect(plainTextToComposeHtml("Hello\nBob\n\nThanks\nAlice")).toBe(
			"<p>Hello<br>Bob</p><p>Thanks<br>Alice</p>",
		);
		expect(plainTextToComposeHtml("<script>alert(1)</script>")).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
	});

	it("returns empty for blank text", () => {
		expect(plainTextToComposeHtml("   ")).toBe("");
	});
});

describe("draftTextForRewrite / applyRewriteToBody", () => {
	it("only sends the user's text, not the signature or quote", () => {
		const body = `<p>pls send invoice</p>${signature}${quote}`;
		expect(draftTextForRewrite(body)).toBe("pls send invoice");
		expect(draftTextForRewrite(`<p><br></p>${signature}${quote}`)).toBe("");
	});

	it("replaces the user's text and leaves the signature and quote untouched", () => {
		const body = `<p>pls send invoice</p>${signature}${quote}`;
		expect(applyRewriteToBody(body, "Please send the invoice.\n\nThank you.")).toBe(
			`<p>Please send the invoice.</p><p>Thank you.</p>${signature}${quote}`,
		);
	});

	it("leaves the body alone when the rewrite is empty", () => {
		const body = `<p>Hello</p>${quote}`;
		expect(applyRewriteToBody(body, "   ")).toBe(body);
	});

	it("intentionally converts inline formatting to plain-text paragraphs", () => {
		// Documented behaviour: rewrite works on the editable text only. Bold/link markup in the
		// editable part is not preserved; signature/quote suffix blocks still are.
		const body = `<p>Hello <strong>Bob</strong>, see <a href="https://docs.example.com">the doc</a>.</p>${quote}`;
		expect(draftTextForRewrite(body)).toBe("Hello Bob, see the doc.");
		expect(applyRewriteToBody(body, "Hi Bob, see the doc.")).toBe(`<p>Hi Bob, see the doc.</p>${quote}`);
	});

	it("refuses to apply when the draft changed while the rewrite was in flight", () => {
		const captured = "<p>Hello Bob</p>";
		const edited = "<p>Hello Bob, one more thing</p>";
		expect(applyRewriteIfUnchanged(captured, captured, "Hi Bob.")).toBe("<p>Hi Bob.</p>");
		expect(applyRewriteIfUnchanged(edited, captured, "Hi Bob.")).toBeNull();
	});
});
