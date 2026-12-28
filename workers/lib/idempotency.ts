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
