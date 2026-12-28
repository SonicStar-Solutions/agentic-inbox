// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/** Pure helpers for the composer's AI rewrite action. */

export type RewriteTone = "formal" | "concise" | "expand" | "fix";

export const REWRITE_OPTIONS: { tone: RewriteTone; label: string; hint: string }[] = [
	{ tone: "fix", label: "Fix grammar", hint: "Spelling, punctuation and phrasing" },
	{ tone: "formal", label: "More formal", hint: "Professional and polite" },
	{ tone: "concise", label: "Make concise", hint: "Shorter and to the point" },
	{ tone: "expand", label: "Expand", hint: "More context and complete thoughts" },
];

export interface ComposeBodyParts {
	/** The part of the editor the user wrote: what gets rewritten. */
	editableHtml: string;
	/** Signature, forwarded message and quoted reply, kept exactly as they were. */
	suffixHtml: string;
}

const QUOTED_SUFFIX = /(\s*(?:<br\s*\/?>\s*)?<blockquote[\s\S]*<\/blockquote>)\s*$/i;
const FORWARD_SUFFIX = /(\s*(?:<br\s*\/?>\s*)?<div style="border: 1px solid #ddd;[\s\S]*<\/div>)\s*$/i;
const SIGNATURE_SUFFIX = /(\s*(?:<br\s*\/?>\s*)?<div style="border-top: 1px solid #ccc;[\s\S]*?<\/div>)\s*$/i;

/**
 * Split a compose body into the user's own text and the trailing blocks the app
 * added (signature, forwarded mail, quoted reply). Those blocks are never sent
 * to the model and are preserved unchanged.
 */
export function splitComposeBody(html: string): ComposeBodyParts {
	let rest = html;
	let suffixHtml = "";

	const quote = rest.match(QUOTED_SUFFIX);
	if (quote) {
		suffixHtml = quote[1];
		rest = rest.slice(0, rest.length - quote[0].length);
	}
	const forward = rest.match(FORWARD_SUFFIX);
	if (forward) {
		suffixHtml = forward[1] + suffixHtml;
		rest = rest.slice(0, rest.length - forward[0].length);
	}
	const signature = rest.match(SIGNATURE_SUFFIX);
	if (signature) {
		suffixHtml = signature[1] + suffixHtml;
		rest = rest.slice(0, rest.length - signature[0].length);
	}

	return { editableHtml: rest, suffixHtml };
}

function decodeEntities(text: string): string {
	return text
		.replace(/&nbsp;/gi, " ")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;|&apos;/gi, "'")
		.replace(/&amp;/gi, "&");
}

function escapeText(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/** Plain text for the model: TipTap HTML -> readable lines. */
export function composeBodyToPlainText(html: string): string {
	const text = html
		.replace(/<style[\s\S]*?<\/style>/gi, "")
		.replace(/<script[\s\S]*?<\/script>/gi, "")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<li[^>]*>/gi, "- ")
		.replace(/<\/(p|h[1-6]|blockquote)>/gi, "\n\n")
		.replace(/<\/(div|li)>/gi, "\n")
		.replace(/<[^>]+>/g, "");
	return decodeEntities(text)
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/** Model output (plain text) -> safe editor HTML: paragraphs and line breaks. */
export function plainTextToComposeHtml(text: string): string {
	const trimmed = text.replace(/\r\n/g, "\n").trim();
	if (!trimmed) return "";
	return trimmed
		.split(/\n{2,}/)
		.map((paragraph) => `<p>${paragraph.split("\n").map(escapeText).join("<br>")}</p>`)
		.join("");
}

/**
 * The user-authored text that would be sent to the rewrite endpoint.
 *
 * This intentionally works on plain text: inline editor formatting (bold, links, lists, ...)
 * is not preserved when a draft is rewritten. The result comes back as plain-text paragraphs;
 * signatures, forwarded blocks and quoted replies are split off and kept untouched.
 */
export function draftTextForRewrite(body: string): string {
	return composeBodyToPlainText(splitComposeBody(body).editableHtml);
}

/** Replace the user-authored part with the rewritten text, keeping the suffix blocks. */
export function applyRewriteToBody(body: string, rewritten: string): string {
	const replacement = plainTextToComposeHtml(rewritten);
	if (!replacement) return body;
	return `${replacement}${splitComposeBody(body).suffixHtml}`;
}

/**
 * Apply a rewrite only if the draft is still exactly what was sent to the model. Returns null
 * when the draft was edited while the rewrite was in flight, so those edits are never overwritten.
 */
export function applyRewriteIfUnchanged(
	currentBody: string,
	capturedBody: string,
	rewritten: string,
): string | null {
	if (currentBody !== capturedBody) return null;
	return applyRewriteToBody(currentBody, rewritten);
}
