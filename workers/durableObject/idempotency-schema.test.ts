// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));

import { MailboxDO } from "./index";

interface Row {
	key: string;
	request_hash: string;
	claim_token?: string | null;
	status: number | null;
	body: string | null;
	created_at: string;
}

/**
 * Small in-memory stand-in for the Durable Object's SQLite table, following the real schema
 * rules we depend on: CREATE TABLE IF NOT EXISTS leaves an existing table alone, ALTER adds a
 * nullable column, and backfill UPDATEs only touch rows whose token is still null/empty.
 */
function makeIdempotencyDb(seed: { withToken: boolean; rows: Row[] }) {
	let columns = seed.withToken
		? ["key", "request_hash", "claim_token", "status", "body", "created_at"]
		: ["key", "request_hash", "status", "body", "created_at"];
	let rows: Row[] = seed.rows.map((r) => ({ ...r, claim_token: r.claim_token ?? null }));

	const exec = vi.fn((query: string, ...params: any[]) => {
		const q = query.replace(/\s+/g, " ").trim();
		if (/^CREATE TABLE IF NOT EXISTS idempotency_keys/i.test(q)) return [];
		if (/^PRAGMA table_info\(idempotency_keys\)/i.test(q)) {
			return columns.map((name, cid) => ({ cid, name, type: "TEXT" }));
		}
		if (/^ALTER TABLE idempotency_keys ADD COLUMN claim_token/i.test(q)) {
			if (!columns.includes("claim_token")) columns.push("claim_token");
			return [];
		}
		if (/^SELECT key FROM idempotency_keys WHERE claim_token IS NULL OR claim_token = ''/i.test(q)) {
			return rows.filter((r) => !r.claim_token).map((r) => ({ key: r.key }));
		}
		if (/^UPDATE idempotency_keys SET claim_token = \? WHERE key = \?/i.test(q)) {
			const row = rows.find((r) => r.key === params[1] && !r.claim_token);
			if (row) row.claim_token = params[0];
			return [];
		}
		if (/^DELETE FROM idempotency_keys WHERE created_at </i.test(q)) {
			rows = rows.filter((r) => !(r.created_at < params[0]));
			return [];
		}
		if (/^SELECT request_hash, status, body FROM idempotency_keys WHERE key = \?/i.test(q)) {
			return rows.filter((r) => r.key === params[0]);
		}
		if (/^INSERT INTO idempotency_keys \(key, request_hash, claim_token, status, body, created_at\)/i.test(q)) {
			rows.push({ key: params[0], request_hash: params[1], claim_token: params[2], status: null, body: null, created_at: params[3] });
			return [];
		}
		if (/^UPDATE idempotency_keys SET status = \?, body = \? WHERE key = \? AND claim_token = \?/i.test(q)) {
			const row = rows.find((r) => r.key === params[2] && r.claim_token === params[3]);
			if (row) {
				row.status = params[0];
				row.body = params[1];
			}
			return [];
		}
		if (/^DELETE FROM idempotency_keys WHERE key = \? AND claim_token = \? AND status IS NULL/i.test(q)) {
			rows = rows.filter((r) => !(r.key === params[0] && r.claim_token === params[1] && r.status === null));
			return [];
		}
		throw new Error(`Unhandled SQL in idempotency test DB: ${q}`);
	});

	return { exec, columns: () => [...columns], rows: () => rows };
}

describe("idempotency_keys schema upgrade for existing Durable Objects", () => {
	it("adds claim_token and backfills unique tokens on an existing pre-upgrade table", async () => {
		const now = new Date().toISOString();
		const db = makeIdempotencyDb({
			withToken: false,
			rows: [
				{ key: "old-done", request_hash: "h-done", status: 202, body: '{"id":"m1"}', created_at: now },
				{ key: "old-pending", request_hash: "h-pending", status: null, body: null, created_at: now },
			],
		});
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).ctx = { storage: { sql: db } };

		const claim = await mailbox.claimIdempotencyKey("new-key", "h-new");

		expect(claim.state).toBe("new");
		const newToken = (claim as { state: "new"; token: string }).token;
		expect(db.columns()).toContain("claim_token");
		const tokens = db.rows().map((r) => r.claim_token);
		expect(tokens.every((t) => typeof t === "string" && t.length > 0)).toBe(true);
		expect(new Set(tokens).size).toBe(tokens.length);

		// Existing completed row keeps its replay response under its backfilled token.
		expect(await mailbox.claimIdempotencyKey("old-done", "h-done")).toEqual({
			state: "replay",
			status: 202,
			body: '{"id":"m1"}',
		});
		// Existing pending row stays in-progress; only its unique backfilled token can complete/release it.
		expect(await mailbox.claimIdempotencyKey("old-pending", "h-pending")).toEqual({ state: "in-progress" });
		const oldPendingToken = db.rows().find((r) => r.key === "old-pending")!.claim_token!;
		await mailbox.releaseIdempotencyKey("old-pending", oldPendingToken);
		expect((await mailbox.claimIdempotencyKey("old-pending", "h-pending")).state).toBe("new");

		// The new claim works normally with its own token.
		await mailbox.completeIdempotencyKey("new-key", newToken, 202, '{"id":"m2"}');
		expect(await mailbox.claimIdempotencyKey("new-key", "h-new")).toEqual({
			state: "replay",
			status: 202,
			body: '{"id":"m2"}',
		});
	});

	it("leaves an already-upgraded table intact and creates a fresh one with claim_token", async () => {
		const now = new Date().toISOString();
		const existing = makeIdempotencyDb({
			withToken: true,
			rows: [{ key: "k1", request_hash: "h1", claim_token: "tok-1", status: 202, body: "ok", created_at: now }],
		});
		const mailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(mailbox as any).ctx = { storage: { sql: existing } };
		expect(await mailbox.claimIdempotencyKey("k1", "h1")).toEqual({ state: "replay", status: 202, body: "ok" });
		expect(existing.rows()[0].claim_token).toBe("tok-1");

		const fresh = makeIdempotencyDb({ withToken: true, rows: [] });
		const freshMailbox = Object.create(MailboxDO.prototype) as MailboxDO;
		(freshMailbox as any).ctx = { storage: { sql: fresh } };
		expect((await freshMailbox.claimIdempotencyKey("k2", "h2")).state).toBe("new");
	});
});
