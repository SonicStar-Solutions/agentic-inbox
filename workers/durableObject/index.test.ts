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

describe("MailboxDO.upsertDraft", () => {
	const draft = {
		id: "d1",
		subject: "Hi",
		sender: "alice@example.com",
		recipient: "bob@example.net",
		date: "2026-01-01T00:00:00.000Z",
		body: "Hello",
	};

	function fakeDb(existing?: Record<string, any> | null) {
		const writes = { inserted: [] as any[], updated: [] as any[] };
		const db = {
			select: () => ({ from: () => ({ where: () => ({ get: () => existing ?? undefined }) }) }),
			update: () => ({
				set: (values: any) => ({
					where: () => ({
						run: () => {
							writes.updated.push(values);
						},
					}),
				}),
			}),
			insert: () => ({
				values: (values: any) => ({
					run: () => {
						writes.inserted.push(values);
					},
				}),
			}),
		};
		return { db, writes };
	}

	function makeMailbox(db: any) {
		let transactions = 0;
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).db = db;
		(mailbox as any).ctx = {
			storage: {
				transactionSync: (fn: () => unknown) => {
					transactions++;
					return fn();
				},
			},
		};
		return { mailbox, transactions: () => transactions };
	}

	it("inserts a new draft in one transaction, with thread_id defaulting to its id", async () => {
		const { db, writes } = fakeDb(null);
		const { mailbox, transactions } = makeMailbox(db);

		expect(await mailbox.upsertDraft(draft, { silent: true })).toBe("created");
		expect(transactions()).toBe(1);
		expect(writes.inserted).toHaveLength(1);
		expect(writes.inserted[0]).toMatchObject({
			id: "d1",
			folder_id: "draft",
			body: "Hello",
			in_reply_to: null,
			thread_id: "d1",
		});
	});

	it("updates an existing draft in place, keeping its id and thread fields", async () => {
		const existing = {
			folder_id: "draft",
			in_reply_to: "orig-1",
			email_references: '["orig-1"]',
			thread_id: "thread-1",
			message_id: null,
			raw_headers: null,
		};
		const { db, writes } = fakeDb(existing);
		const { mailbox } = makeMailbox(db);

		expect(await mailbox.upsertDraft({ ...draft, body: "Updated" }, { silent: true })).toBe("updated");
		expect(writes.inserted).toHaveLength(0);
		expect(writes.updated).toHaveLength(1);
		expect(writes.updated[0]).toMatchObject({
			id: "d1",
			folder_id: "draft",
			body: "Updated",
			in_reply_to: "orig-1",
			email_references: '["orig-1"]',
			thread_id: "thread-1",
		});
	});

	it("uses thread fields supplied by the caller when present", async () => {
		const existing = {
			folder_id: "draft",
			in_reply_to: "old",
			email_references: null,
			thread_id: "old-thread",
			message_id: null,
			raw_headers: null,
		};
		const { db, writes } = fakeDb(existing);
		const { mailbox } = makeMailbox(db);

		await mailbox.upsertDraft({ ...draft, in_reply_to: "new", thread_id: "new-thread" }, { silent: true });
		expect(writes.updated[0]).toMatchObject({ in_reply_to: "new", thread_id: "new-thread" });
	});

	it("lets caller-supplied message_id and raw_headers replace existing draft values", async () => {
		const existing = {
			folder_id: "draft",
			in_reply_to: null,
			email_references: null,
			thread_id: "t1",
			message_id: "old-message-id",
			raw_headers: "[]",
		};
		const { db, writes } = fakeDb(existing);
		const { mailbox } = makeMailbox(db);

		await mailbox.upsertDraft(
			{ ...draft, message_id: "new-message-id", raw_headers: '[{"key":"x","value":"y"}]' },
			{ silent: true },
		);
		expect(writes.updated[0]).toMatchObject({
			message_id: "new-message-id",
			raw_headers: '[{"key":"x","value":"y"}]',
		});
	});

	it("keeps existing message_id and raw_headers when the caller does not supply them", async () => {
		const existing = {
			folder_id: "draft",
			in_reply_to: null,
			email_references: null,
			thread_id: "t1",
			message_id: "old-message-id",
			raw_headers: "[]",
		};
		const { db, writes } = fakeDb(existing);
		const { mailbox } = makeMailbox(db);

		await mailbox.upsertDraft({ ...draft }, { silent: true });
		expect(writes.updated[0]).toMatchObject({ message_id: "old-message-id", raw_headers: "[]" });
	});

	it("refuses an id that lives outside Drafts without writing anything", async () => {
		const existing = {
			folder_id: "sent",
			in_reply_to: null,
			email_references: null,
			thread_id: "t1",
			message_id: "m1",
			raw_headers: null,
		};
		const { db, writes } = fakeDb(existing);
		const { mailbox, transactions } = makeMailbox(db);

		expect(await mailbox.upsertDraft(draft, { silent: true })).toBeNull();
		expect(transactions()).toBe(1);
		expect(writes.inserted).toHaveLength(0);
		expect(writes.updated).toHaveLength(0);
	});
});
