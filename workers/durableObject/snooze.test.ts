// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it, vi } from "vitest";

// The durable object base class comes from the Workers runtime, which isn't loaded in tests.
vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));

import { MailboxDO } from "./index";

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

	it("snoozeEmail only accepts received mail and rejects Sent/Draft/Trash/snoozed", async () => {
		const queries: { query: string; params: unknown[] }[] = [];
		const sql = {
			exec: vi.fn((query: string, ...params: unknown[]) => {
				queries.push({ query, params });
				return [];
			}),
		};
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).ctx = { storage: { sql } };

		expect(await mailbox.snoozeEmail("s1", "2099-01-01T00:00:00.000Z", { silent: true })).toBe(false);
		expect(queries).toHaveLength(1);
		expect(queries[0].query).toContain("folder_id NOT IN ('sent', 'draft', 'trash', 'snoozed')");
		expect(queries[0].params).toEqual(["s1"]);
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
