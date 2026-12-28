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

describe("MailboxDO idempotency keys", () => {
	function fakeSql() {
		let rows: any[] = [];
		const exec = vi.fn((query: string, ...params: any[]) => {
			if (/CREATE TABLE/i.test(query)) return [];
			if (/DELETE FROM idempotency_keys WHERE created_at </i.test(query)) {
				rows = rows.filter((r) => !(r.created_at < params[0]));
				return [];
			}
			if (/DELETE FROM idempotency_keys WHERE key = \? AND request_hash = \? AND status IS NULL/i.test(query)) {
				rows = rows.filter((r) => !(r.key === params[0] && r.request_hash === params[1] && r.status === null));
				return [];
			}
			if (/SELECT request_hash, status, body FROM idempotency_keys/i.test(query)) {
				return rows.filter((r) => r.key === params[0]);
			}
			if (/INSERT INTO idempotency_keys/i.test(query)) {
				rows.push({ key: params[0], request_hash: params[1], status: null, body: null, created_at: params[2] });
				return [];
			}
			if (/UPDATE idempotency_keys SET status/i.test(query)) {
				const row = rows.find((r) => r.key === params[2] && r.request_hash === params[3]);
				if (row) {
					row.status = params[0];
					row.body = params[1];
				}
				return [];
			}
			return [];
		});
		return { exec, rows: () => rows };
	}

	function setup() {
		const sql = fakeSql();
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).ctx = { storage: { sql } };
		return { mailbox, sql };
	}

	it("claims a key once, reports in-progress, then replays the completed response", async () => {
		const { mailbox } = setup();
		expect(await mailbox.claimIdempotencyKey("k1", "hash-a")).toEqual({ state: "new" });
		expect(await mailbox.claimIdempotencyKey("k1", "hash-a")).toEqual({ state: "in-progress" });
		await mailbox.completeIdempotencyKey("k1", "hash-a", 202, '{"id":"m1"}');
		expect(await mailbox.claimIdempotencyKey("k1", "hash-a")).toEqual({ state: "replay", status: 202, body: '{"id":"m1"}' });
	});

	it("reports a conflict when the same key carries a different request", async () => {
		const { mailbox } = setup();
		await mailbox.claimIdempotencyKey("k1", "hash-a");
		expect(await mailbox.claimIdempotencyKey("k1", "hash-b")).toEqual({ state: "conflict" });
	});

	it("releases a pending claim after failure but never a completed one", async () => {
		const { mailbox } = setup();
		await mailbox.claimIdempotencyKey("pending", "h");
		await mailbox.releaseIdempotencyKey("pending", "h");
		expect(await mailbox.claimIdempotencyKey("pending", "h")).toEqual({ state: "new" });

		await mailbox.claimIdempotencyKey("done", "h");
		await mailbox.completeIdempotencyKey("done", "h", 202, "ok");
		await mailbox.releaseIdempotencyKey("done", "h");
		expect(await mailbox.claimIdempotencyKey("done", "h")).toEqual({ state: "replay", status: 202, body: "ok" });
	});

	it("expires keys after 24 hours", async () => {
		const { mailbox } = setup();
		const t0 = new Date("2026-01-01T00:00:00Z");
		await mailbox.claimIdempotencyKey("k1", "hash-a", t0);
		await mailbox.completeIdempotencyKey("k1", "hash-a", 202, "old");
		const t1 = new Date(t0.getTime() + 24 * 60 * 60 * 1000 + 1000);
		expect(await mailbox.claimIdempotencyKey("k1", "hash-a", t1)).toEqual({ state: "new" });
	});

	it("does not let an expired request's completion or release touch a recycled key", async () => {
		const { mailbox } = setup();
		const t0 = new Date("2026-01-01T00:00:00Z");
		const t1 = new Date(t0.getTime() + 24 * 60 * 60 * 1000 + 1000);
		// First request claims the key, then stalls past the TTL without completing.
		await mailbox.claimIdempotencyKey("k1", "hash-old", t0);
		// The key expires and a new request with a different body claims it.
		expect(await mailbox.claimIdempotencyKey("k1", "hash-new", t1)).toEqual({ state: "new" });

		// The old request finally finishes (or fails): neither call may alter the new claim.
		await mailbox.completeIdempotencyKey("k1", "hash-old", 202, "old-response");
		await mailbox.releaseIdempotencyKey("k1", "hash-old");
		expect(await mailbox.claimIdempotencyKey("k1", "hash-new", t1)).toEqual({ state: "in-progress" });

		// The new request can still complete normally.
		await mailbox.completeIdempotencyKey("k1", "hash-new", 202, "new-response");
		expect(await mailbox.claimIdempotencyKey("k1", "hash-new", t1)).toEqual({
			state: "replay",
			status: 202,
			body: "new-response",
		});
	});
});
