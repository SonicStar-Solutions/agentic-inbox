// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import type { Email } from "~/types";
import { buildBulkRequest, groupRowsByMailbox } from "./bulk";

describe("buildBulkRequest (#88)", () => {
	const rows = [
		{ id: "a", thread_id: "ta", thread_count: 1 },
		{ id: "b", thread_id: "tb", thread_count: 3 },
		{ id: "c", thread_id: null },
		{ id: "d", thread_id: "tb", thread_count: 3 },
	];
	it("targets threads for conversations and ids for single messages", () => {
		expect(buildBulkRequest("read", rows, "inbox")).toEqual({
			action: "read", ids: ["a", "c"], thread_ids: ["tb"], folder: "inbox",
		});
	});
	it("omits folder when there are no thread targets and carries the destination for move", () => {
		expect(buildBulkRequest("move", rows.slice(0, 1), "inbox", "archive")).toEqual({
			action: "move", ids: ["a"], thread_ids: [], folderId: "archive",
		});
	});
});

describe("groupRowsByMailbox", () => {
	const row = (id: string, mailboxId?: string): Email => ({
		id,
		subject: id,
		sender: "sender@example.com",
		recipient: "recipient@example.com",
		date: "2026-01-01T00:00:00.000Z",
		read: false,
		starred: false,
		mailboxId,
	});
	const rows = [
		row("a", "one@example.com"),
		row("b", "two@example.com"),
		row("c", "one@example.com"),
		row("d"),
		row("e", "two@example.com"),
	];
	const groups = groupRowsByMailbox(rows);

	it("groups mixed-mailbox rows, preserving first-seen mailbox order and row order", () => {
		expect([...groups.keys()]).toEqual(["one@example.com", "two@example.com", ""]);
		expect(groups.get("one@example.com")?.map((r) => r.id)).toEqual(["a", "c"]);
		expect(groups.get("two@example.com")?.map((r) => r.id)).toEqual(["b", "e"]);
	});

	it("falls back to the empty key for rows without a mailboxId", () => {
		expect(groups.get("")?.map((r) => r.id)).toEqual(["d"]);
	});
});
