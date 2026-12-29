// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

export interface HighlightPart {
	text: string;
	highlight: boolean;
}

/**
 * Split text into matched and unmatched runs for search-result highlighting.
 * Operator clauses (`from:`, `to:`, `subject:`, `in:`, `is:`, `has:`, `before:`, `after:`,
 * quoted or bare) are stripped from the query first; the remaining free text is matched
 * case-insensitively with regex metacharacters treated literally. Never throws.
 */
export function highlightParts(text: string, query: string): HighlightPart[] {
	if (!text) return [];
	if (!query) return [{ text, highlight: false }];
	const freeText = query
		.replace(/\b(?:from|to|subject|in|is|has|before|after):"[^"]*"/gi, "")
		.replace(/\b(?:from|to|subject|in|is|has|before|after):\S+/gi, "")
		.trim();
	if (!freeText) return [{ text, highlight: false }];
	const escaped = freeText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	try {
		const regex = new RegExp(`(${escaped})`, "gi");
		const parts = text.split(regex);
		if (parts.length === 1) return [{ text, highlight: false }];
		const lowerFreeText = freeText.toLowerCase();
		return parts
			.filter((part) => part.length > 0)
			.map((part) => ({
				text: part,
				highlight: part.toLowerCase() === lowerFreeText,
			}));
	} catch {
		return [{ text, highlight: false }];
	}
}
