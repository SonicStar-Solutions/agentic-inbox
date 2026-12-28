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

	it("snoozeEmail rejects Sent, Draft, Trash and already-snoozed emails, but accepts received mail", async () => {
		for (const folder of ["sent", "draft", "trash", "snoozed"]) {
			const queries: { query: string; params: unknown[] }[] = [];
			const sql = {
				exec: vi.fn((query: string, ...params: unknown[]) => {
					queries.push({ query, params });
					if (/SELECT id, folder_id FROM emails WHERE id = \?/i.test(query)) return [{ id: "e1", folder_id: folder }];
					return [];
				}),
			};
			const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
			(mailbox as any).ctx = { storage: { sql } };

			expect(await mailbox.snoozeEmail("e1", "2099-01-01T00:00:00.000Z", { silent: true }), folder).toBe(false);
			expect(queries).toHaveLength(1);
			expect(queries[0].params).toEqual(["e1"]);
		}

		const queries: { query: string; params: unknown[] }[] = [];
		const sql = {
			exec: vi.fn((query: string, ...params: unknown[]) => {
				queries.push({ query, params });
				if (/SELECT id, folder_id FROM emails WHERE id = \?/i.test(query)) return [{ id: "e1", folder_id: "inbox" }];
				return [];
			}),
		};
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).ctx = { storage: { sql } };
		expect(await mailbox.snoozeEmail("e1", "2099-01-01T00:00:00.000Z", { silent: true })).toBe(true);
		expect(queries.some((q) => /INSERT INTO snoozed_emails/i.test(q.query))).toBe(true);
		expect(queries.some((q) => /UPDATE emails SET folder_id = \?, read = 1 WHERE id = \?/i.test(q.query))).toBe(true);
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

	it("snoozing from a custom folder, deleting that folder, then unsnoozing restores the email to Archive", async () => {
		const folders = new Set(["inbox", "archive", "projects", "snoozed"]);
		const emails = new Map<string, { id: string; folder_id: string; read: number }>([
			["e1", { id: "e1", folder_id: "projects", read: 0 }],
		]);
		const snoozed = new Map<string, { original_folder_id: string; snooze_until: string }>();
		const sql = {
			exec: vi.fn((query: string, ...params: any[]) => {
				const q = query.replace(/\s+/g, " ").trim();
				if (/^SELECT id, folder_id FROM emails WHERE id = \?$/i.test(q)) {
					const email = emails.get(params[0]);
					return email ? [{ id: email.id, folder_id: email.folder_id }] : [];
				}
				if (/^INSERT INTO snoozed_emails/i.test(q)) {
					const email = emails.get(params[2])!;
					const existing = snoozed.get(email.id);
					snoozed.set(email.id, {
						original_folder_id: existing?.original_folder_id ?? email.folder_id,
						snooze_until: params[0],
					});
					return [];
				}
				if (/^UPDATE emails SET folder_id = \?, read = 1 WHERE id = \?$/i.test(q)) {
					const email = emails.get(params[1])!;
					email.folder_id = params[0];
					email.read = 1;
					return [];
				}
				if (/^UPDATE emails SET folder_id = \?, read = 0 WHERE id = \?$/i.test(q)) {
					const email = emails.get(params[1])!;
					email.folder_id = params[0];
					email.read = 0;
					return [];
				}
				if (/^UPDATE emails SET folder_id = \? WHERE folder_id = \?$/i.test(q)) {
					for (const email of emails.values()) if (email.folder_id === params[1]) email.folder_id = params[0];
					return [];
				}
				if (/^UPDATE snoozed_emails SET original_folder_id = \? WHERE original_folder_id = \?$/i.test(q)) {
					for (const row of snoozed.values()) if (row.original_folder_id === params[1]) row.original_folder_id = params[0];
					return [];
				}
				if (/^SELECT email_id, original_folder_id FROM snoozed_emails WHERE email_id = \?$/i.test(q)) {
					const row = snoozed.get(params[0]);
					return row ? [{ email_id: params[0], original_folder_id: row.original_folder_id }] : [];
				}
				if (/^SELECT 1 FROM folders WHERE id = \?$/i.test(q)) {
					return folders.has(params[0]) ? [{ 1: 1 }] : [];
				}
				if (/^DELETE FROM snoozed_emails WHERE email_id = \?$/i.test(q)) {
					snoozed.delete(params[0]);
					return [];
				}
				throw new Error(`Unhandled SQL in snooze test DB: ${q}`);
			}),
		};
		const db = {
			select: () => ({ from: () => ({ where: () => ({ get: () => ({ is_deletable: 1 }) }) }) }),
			delete: () => ({ where: () => ({ run: () => {} }) }),
		};
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).db = db;
		(mailbox as any).ctx = { storage: { sql } };

		// 1. Snooze from the custom folder.
		expect(await mailbox.snoozeEmail("e1", "2099-01-01T00:00:00.000Z", { silent: true })).toBe(true);
		expect(emails.get("e1")?.folder_id).toBe("snoozed");
		expect(snoozed.get("e1")?.original_folder_id).toBe("projects");

		// 2. Delete the custom folder while the email is snoozed.
		expect(await mailbox.deleteFolder("projects", { silent: true })).toBe(true);
		expect(snoozed.get("e1")?.original_folder_id).toBe("archive");

		// 3. Unsnoozing restores it to Archive, unread.
		expect(await mailbox.unsnoozeEmail("e1", { silent: true })).toBe(true);
		expect(emails.get("e1")).toMatchObject({ folder_id: "archive", read: 0 });
		expect(snoozed.has("e1")).toBe(false);
	});

	it("moving a snoozed email clears its snooze row so expiry cannot overwrite the move", async () => {
		const emails = new Map([["e1", { id: "e1", folder_id: "snoozed", read: 1 }]]);
		const snoozed = new Map([["e1", { original_folder_id: "projects", snooze_until: "2099-01-01T00:00:00.000Z" }]]);
		const sql = {
			exec: vi.fn((query: string, ...params: any[]) => {
				const q = query.replace(/\s+/g, " ").trim();
				if (/^SELECT folder_id FROM emails WHERE id = \?$/i.test(q)) {
					const email = emails.get(params[0]);
					return email ? [{ folder_id: email.folder_id }] : [];
				}
				if (/^DELETE FROM snoozed_emails WHERE email_id = \?$/i.test(q)) {
					snoozed.delete(params[0]);
					return [];
				}
				if (/^UPDATE emails SET read = 0 WHERE id = \?$/i.test(q)) {
					const email = emails.get(params[0]);
					if (email) email.read = 0;
					return [];
				}
				if (/^SELECT email_id, original_folder_id FROM snoozed_emails WHERE email_id = \?$/i.test(q)) {
					const row = snoozed.get(params[0]);
					return row ? [{ email_id: params[0], original_folder_id: row.original_folder_id }] : [];
				}
				throw new Error(`Unhandled SQL in move test: ${q}`);
			}),
		};
		const db = {
			select: () => ({ from: () => ({ where: () => ({ get: () => ({ id: "archive" }) }) }) }),
			update: () => ({
				set: (values: { folder_id: string }) => ({
					where: () => ({
						run: () => {
							emails.get("e1")!.folder_id = values.folder_id;
						},
					}),
				}),
			}),
			delete: () => ({ where: () => ({ run: () => {} }) }),
		};
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).db = db;
		(mailbox as any).ctx = { storage: { sql } };

		expect(await mailbox.moveEmail("e1", "archive", { silent: true })).toBe(true);

		expect(emails.get("e1")).toMatchObject({ folder_id: "archive", read: 0 });
		expect(snoozed.has("e1")).toBe(false);
		// No stale snooze row remains, so a later unsnooze cannot restore the old folder.
		expect(await mailbox.unsnoozeEmail("e1", { silent: true })).toBe(false);
		expect(emails.get("e1")?.folder_id).toBe("archive");
		// The hidden snooze folder is never a move target.
		expect(await mailbox.moveEmail("e1", "snoozed", { silent: true })).toBe(false);
	});

	it("bulk move excludes snoozed emails and counts only the rows actually moved", async () => {
		const queries: { query: string; params: unknown[] }[] = [];
		const sql = {
			exec: vi.fn((query: string, ...params: unknown[]) => {
				queries.push({ query, params });
				if (/SELECT id FROM folders WHERE id = \? LIMIT 1/i.test(query)) return [{ id: "archive" }];
				if (/SELECT COUNT\(\*\) AS n FROM emails WHERE/i.test(query)) return [{ n: 1 }];
				return [];
			}),
		};
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).ctx = { storage: { sql } };

		const result = await mailbox.bulkUpdate(
			{ action: "move", ids: ["e1", "e2"], thread_ids: [], folderId: "archive" } as any,
			{ silent: true },
		);

		expect(result).toEqual({ count: 1, attachments: [] });
		const update = queries.find((q) => /UPDATE emails SET folder_id = \? WHERE/i.test(q.query));
		expect(update?.query).toContain("folder_id != 'snoozed'");
		expect(update?.params).toEqual(["archive", "e1", "e2"]);

		const refused = await mailbox.bulkUpdate(
			{ action: "move", ids: ["e1"], thread_ids: [], folderId: "snoozed" } as any,
			{ silent: true },
		);
		expect(refused).toEqual({ error: "Folder not found" });
	});
});
