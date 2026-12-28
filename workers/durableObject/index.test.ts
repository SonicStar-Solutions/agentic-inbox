// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it, vi } from "vitest";

// The durable object base class comes from the Workers runtime, which isn't loaded in tests.
vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));

import { MailboxDO } from "./index";

describe("MailboxDO.getEmailsByLabel", () => {
	it("returns read and starred as booleans, not SQLite integers", async () => {
		const rows = [
			{ id: "e1", subject: "Hello", read: 1, starred: 0 },
			{ id: "e2", subject: "Unread star", read: 0, starred: 1 },
		];
		const sql = {
			exec: vi.fn((query: string) => (query.includes("COUNT(*)") ? [{ n: rows.length }] : rows)),
		};
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).ctx = { storage: { sql } };

		const result = await mailbox.getEmailsByLabel("form");

		expect(result.totalCount).toBe(2);
		expect(result.emails).toEqual([
			{ id: "e1", subject: "Hello", read: true, starred: false },
			{ id: "e2", subject: "Unread star", read: false, starred: true },
		]);
	});
});
