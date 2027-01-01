// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { dedupeRows, isRowSelected, rowKey } from "./rows";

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

describe("isRowSelected", () => {
	const row = { id: "e1", mailboxId: "alice@example.com" };

	it("requires both the id and the mailbox when the selection carries one", () => {
		expect(isRowSelected(row, "e1", "alice@example.com")).toBe(true);
		expect(isRowSelected(row, "e1", "bob@example.com")).toBe(false);
		expect(isRowSelected(row, "e2", "alice@example.com")).toBe(false);
	});

	it("does not match a mailbox-carrying row against a selection with no mailbox", () => {
		expect(isRowSelected(row, "e1", null)).toBe(false);
		expect(isRowSelected(row, "e1", undefined)).toBe(false);
	});

	it("matches rows and selections that both carry no mailbox", () => {
		expect(isRowSelected({ id: "e1" }, "e1", null)).toBe(true);
		expect(isRowSelected({ id: "e1" }, "e1", undefined)).toBe(true);
	});

	it("does not match a row without a mailboxId against a mailbox-carrying selection", () => {
		expect(isRowSelected({ id: "e1" }, "e1", "alice@example.com")).toBe(false);
	});

	it("is false when nothing is selected", () => {
		expect(isRowSelected(row, null, "alice@example.com")).toBe(false);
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
