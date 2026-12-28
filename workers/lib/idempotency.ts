// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import type { Context } from "hono";

export const IDEMPOTENCY_HEADER = "Idempotency-Key";
export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export type IdempotencyClaim =
	/** [token] identifies this exact claim (generation), even if the key is later recycled. */
	| { state: "new"; token: string }
	| { state: "in-progress" }
	| { state: "conflict" }
	| { state: "replay"; status: number; body: string };

export interface IdempotencySql {
	exec(query: string, ...params: unknown[]): Iterable<Record<string, unknown>>;
}

/**
 * Ensure the idempotency table exists with a `claim_token` column.
 *
 * Deployments created by an earlier build have `idempotency_keys` without `claim_token`, and
 * CREATE TABLE IF NOT EXISTS does not alter an existing table. Detect the missing column with
 * PRAGMA table_info, add it, and backfill every existing row with its own random token (one
 * UPDATE per row) before any claim SQL uses the column. Existing completed rows keep their
 * replay state; existing pending rows remain pending under their new unique token.
 */
export function ensureIdempotencySchema(sql: IdempotencySql): void {
	sql.exec(
		`CREATE TABLE IF NOT EXISTS idempotency_keys (
			key TEXT PRIMARY KEY,
			request_hash TEXT NOT NULL,
			claim_token TEXT NOT NULL,
			status INTEGER,
			body TEXT,
			created_at TEXT NOT NULL
		)`,
	);
	const columns = [...sql.exec(`PRAGMA table_info(idempotency_keys)`)].map((row) => String(row.name ?? ""));
	if (!columns.includes("claim_token")) {
		sql.exec(`ALTER TABLE idempotency_keys ADD COLUMN claim_token TEXT`);
	}
	// Backfill every row without a token (all rows of a pre-upgrade table, or rows left by a
	// partial upgrade) with a unique token, one UPDATE per row.
	const untokened = [...sql.exec(`SELECT key FROM idempotency_keys WHERE claim_token IS NULL OR claim_token = ''`)];
	for (const row of untokened) {
		sql.exec(
			`UPDATE idempotency_keys SET claim_token = ? WHERE key = ? AND (claim_token IS NULL OR claim_token = '')`,
			crypto.randomUUID(),
			String(row.key),
		);
	}
}

/** Stable request fingerprint: method + path + raw body. */
export async function hashIdempotentRequest(method: string, pathname: string, body: string): Promise<string> {
	const data = new TextEncoder().encode(`${method} ${pathname}\n${body}`);
	const digest = await crypto.subtle.digest("SHA-256", data);
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Wrap a send-like route so a repeated `Idempotency-Key` cannot deliver twice.
 * The first request claims the key in the mailbox Durable Object; a completed
 * request replays its stored response, and concurrent or mismatched requests
 * get 409 without calling the handler. Failed (non-2xx) attempts release the
 * key so the client can retry.
 */
export async function withIdempotency(c: Context<any>, handler: () => Promise<Response>): Promise<Response> {
	const rawKey = c.req.header(IDEMPOTENCY_HEADER);
	if (rawKey === undefined) return handler();
	const key = rawKey.trim();
	if (!key) return c.json({ error: "Idempotency-Key must not be empty" }, 400);
	if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
		return c.json({ error: `Idempotency-Key must be ${MAX_IDEMPOTENCY_KEY_LENGTH} characters or fewer` }, 400);
	}

	const bodyText = await c.req.raw.clone().text();
	const requestHash = await hashIdempotentRequest(c.req.method, new URL(c.req.url).pathname, bodyText);
	const stub = (c.var as any).mailboxStub;
	const claim = (await stub.claimIdempotencyKey(key, requestHash)) as IdempotencyClaim;

	if (claim.state === "conflict") {
		return c.json({ error: "Idempotency-Key was already used with a different request" }, 409);
	}
	if (claim.state === "in-progress") {
		return c.json({ error: "A request with this Idempotency-Key is still in progress" }, 409);
	}
	if (claim.state === "replay") {
		return new Response(claim.body, {
			status: claim.status,
			headers: { "Content-Type": "application/json", "Idempotency-Replayed": "true" },
		});
	}

	// Everything below is scoped to this claim's token: after the 24h TTL the same key (even
	// with an identical payload/hash) can be reclaimed, and an old request must not touch it.
	const claimToken = claim.token;
	let response: Response;
	try {
		response = await handler();
	} catch (e) {
		await stub.releaseIdempotencyKey(key, claimToken).catch(() => {});
		throw e;
	}

	if (!response.ok) {
		await stub.releaseIdempotencyKey(key, claimToken).catch(() => {});
		return response;
	}

	// The handler has already run (and may have delivered the mail). If saving its result
	// fails, keep the claim pending instead of releasing it: a retry then gets 409
	// "in progress" rather than delivering a second time. The 24h TTL clears it.
	try {
		const text = await response.clone().text();
		await stub.completeIdempotencyKey(key, claimToken, response.status, text);
	} catch (e) {
		console.error("Failed to store idempotency result:", (e as Error)?.message || e);
	}
	return response;
}
