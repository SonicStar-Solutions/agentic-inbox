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

describe("MailboxDO snooze interactions", () => {
	it("listLabels excludes snoozed (and trash) emails from label counts", async () => {
		const queries: string[] = [];
		const sql = {
			exec: vi.fn((query: string) => {
				queries.push(query);
				return [{ id: "l1", name: "Work", color: "slate", count: 2 }];
			}),
		};
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).ctx = { storage: { sql } };

		const labels = await mailbox.listLabels();

		expect(queries[0]).toContain("e.folder_id NOT IN ('trash', 'snoozed')");
		expect(labels).toEqual([{ id: "l1", name: "Work", color: "slate", count: 2 }]);
	});

	it("deleteFolder repoints snoozed rows that came from the deleted folder to Archive", async () => {
		const sqlCalls: { query: string; params: unknown[] }[] = [];
		const db = {
			select: () => ({ from: () => ({ where: () => ({ get: () => ({ is_deletable: 1 }) }) }) }),
			delete: () => ({ where: () => ({ run: () => {} }) }),
		};
		const sql = {
			exec: vi.fn((query: string, ...params: unknown[]) => {
				sqlCalls.push({ query, params });
				return [];
			}),
		};
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).db = db;
		(mailbox as any).ctx = { storage: { sql } };

		expect(await mailbox.deleteFolder("projects", { silent: true })).toBe(true);

		expect(sqlCalls).toEqual([
			{ query: expect.stringContaining("UPDATE emails SET folder_id = ? WHERE folder_id = ?"), params: ["archive", "projects"] },
			{
				query: expect.stringContaining("UPDATE snoozed_emails SET original_folder_id = ? WHERE original_folder_id = ?"),
				params: ["archive", "projects"],
			},
		]);
	});
});
