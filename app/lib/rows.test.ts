// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { dedupeRows, rowKey } from "./rows";

describe("rowKey", () => {
	it("combines the owning mailbox and the id", () => {
		expect(rowKey({ id: "e1", mailboxId: "alice@example.com" })).toBe(
			"alice@example.com\0e1",
		);
	});

	it("falls back to an empty mailbox part when mailboxId is missing", () => {
		expect(rowKey({ id: "e1" })).toBe("\0e1");
	});

	it("separates the same id in two mailboxes", () => {
		expect(rowKey({ id: "shared", mailboxId: "alice@example.com" })).not.toBe(
			rowKey({ id: "shared", mailboxId: "bob@example.com" }),
		);
	});
});

describe("dedupeRows", () => {
	const a = { id: "1", mailboxId: "alice@example.com", subject: "A" };
	const b = { id: "2", mailboxId: "bob@example.com", subject: "B" };
	const duplicateOfA = { id: "1", mailboxId: "alice@example.com", subject: "A again" };

	it("keeps the first occurrence and preserves order", () => {
		expect(dedupeRows([a, b, duplicateOfA])).toEqual([a, b]);
	});

	it("treats the same id in different mailboxes as distinct rows", () => {
		const inAlice = { id: "shared", mailboxId: "alice@example.com" };
		const inBob = { id: "shared", mailboxId: "bob@example.com" };
		expect(dedupeRows([inAlice, inBob])).toEqual([inAlice, inBob]);
	});

	it("dedupes rows with no mailbox by id alone", () => {
		const first = { id: "1" };
		const second = { id: "1" };
		expect(dedupeRows([first, second])).toEqual([first]);
	});

	it("returns an empty list unchanged", () => {
		expect(dedupeRows([])).toEqual([]);
	});
});
