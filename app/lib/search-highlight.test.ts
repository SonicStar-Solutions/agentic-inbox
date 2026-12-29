// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { highlightParts } from "./search-highlight";

describe("highlightParts", () => {
	it("returns empty for empty text and one unmatched part for an empty query", () => {
		expect(highlightParts("", "hello")).toEqual([]);
		expect(highlightParts("hello", "")).toEqual([{ text: "hello", highlight: false }]);
	});

	it("highlights free text case-insensitively while preserving the original text", () => {
		expect(highlightParts("Hello World", "world")).toEqual([
			{ text: "Hello ", highlight: false },
			{ text: "World", highlight: true },
		]);
	});

	it("marks every occurrence", () => {
		expect(highlightParts("a x a", "a")).toEqual([
			{ text: "a", highlight: true },
			{ text: " x ", highlight: false },
			{ text: "a", highlight: true },
		]);
	});

	it("strips bare operator clauses before matching", () => {
		expect(highlightParts("Alice sent an invoice", "from:alice is:unread invoice")).toEqual([
			{ text: "Alice sent an ", highlight: false },
			{ text: "invoice", highlight: true },
		]);
	});

	it("strips quoted operator clauses before matching", () => {
		expect(highlightParts("Alice sent a report", 'from:"Alice Smith" subject:"Q3 report" report')).toEqual([
			{ text: "Alice sent a ", highlight: false },
			{ text: "report", highlight: true },
		]);
	});

	it("leaves the text unmatched when the query has only operators", () => {
		expect(highlightParts("Hello", "from:alice has:attachment")).toEqual([
			{ text: "Hello", highlight: false },
		]);
	});

	it("treats regex metacharacters as literal text", () => {
		expect(highlightParts("Cost is $5.00 today", "$5.00")).toEqual([
			{ text: "Cost is ", highlight: false },
			{ text: "$5.00", highlight: true },
			{ text: " today", highlight: false },
		]);
		expect(highlightParts("aXb", "a.b")).toEqual([{ text: "aXb", highlight: false }]);
	});

	it("leaves the text unmatched when nothing matches", () => {
		expect(highlightParts("Hello", "world")).toEqual([{ text: "Hello", highlight: false }]);
	});
});
