// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../index";
import { fakeExecutionCtx, jsonPost, makeFakeEnv } from "../test-utils";

const BASE = "/api/v1/mailboxes/alice@example.com";
const compose = { to: "dave@example.net", from: "alice@example.com", subject: "Hi", text: "hello" };
const keyed = (key: string | null, body: unknown = compose): RequestInit => ({
	...jsonPost(body),
	headers: { "Content-Type": "application/json", ...(key === null ? {} : { "Idempotency-Key": key }) },
});
const send = (env: any, init: RequestInit = keyed("k1")) =>
	app.request(`${BASE}/emails`, init, env, fakeExecutionCtx().ctx);

afterEach(() => vi.restoreAllMocks());

describe("Idempotency-Key on send endpoints", () => {
	it("replays the first response for a repeated key without sending again", async () => {
		const { env, sent } = makeFakeEnv();

		const first = await send(env);
		expect(first.status).toBe(202);
		const firstBody = await first.json();

		const second = await send(env);
		expect(second.status).toBe(202);
		expect(second.headers.get("Idempotency-Replayed")).toBe("true");
		expect(await second.json()).toEqual(firstBody);
		expect(sent).toHaveLength(1);
	});

	it("sends normally when no key is supplied", async () => {
		const { env, sent } = makeFakeEnv();
		expect((await send(env, keyed(null))).status).toBe(202);
		expect((await send(env, keyed(null))).status).toBe(202);
		expect(sent).toHaveLength(2);
	});

	it("rejects reusing a key with a different payload (409) without sending", async () => {
		const { env, sent } = makeFakeEnv();
		await send(env);
		const res = await send(env, keyed("k1", { ...compose, subject: "Different" }));
		expect(res.status).toBe(409);
		expect(sent).toHaveLength(1);
	});

	it("rejects blank or overlong keys (400) without sending", async () => {
		const { env, sent } = makeFakeEnv();
		expect((await send(env, keyed("   "))).status).toBe(400);
		expect((await send(env, keyed("k".repeat(256)))).status).toBe(400);
		expect(sent).toHaveLength(0);
	});

	it("does not deliver twice for concurrent requests with the same key", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const { env, sent } = makeFakeEnv({
			sendImpl: async () => {
				await gate;
				return { messageId: "<provider-1@example.com>" };
			},
		});

		const firstPromise = send(env);
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		const concurrent = await send(env);
		expect(concurrent.status).toBe(409);
		expect(await concurrent.json()).toMatchObject({ error: expect.stringContaining("in progress") });

		release();
		const first = await firstPromise;
		expect(first.status).toBe(202);
		const firstBody = await first.json();

		const retry = await send(env);
		expect(retry.status).toBe(202);
		expect(await retry.json()).toEqual(firstBody);
		expect(sent).toHaveLength(1);
	});

	it("does not release the claim when storing the completed result fails, so a retry cannot deliver twice", async () => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { env, sent } = makeFakeEnv();
		env.MAILBOX.get("alice@example.com").completeIdempotencyKey = async () => {
			throw new Error("storage down");
		};

		const first = await send(env);
		expect(first.status).toBe(202);
		expect(sent).toHaveLength(1);

		const retry = await send(env);
		expect(retry.status).toBe(409);
		expect(await retry.json()).toMatchObject({ error: expect.stringContaining("in progress") });
		expect(sent).toHaveLength(1);
		expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Failed to store idempotency result"), "storage down");
	});

	it("releases the key after a failed attempt so the client can retry", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		let attempts = 0;
		const { env, sent } = makeFakeEnv({
			sendImpl: async () => {
				attempts++;
				if (attempts === 1) throw new Error("provider unavailable");
				return { messageId: "<provider-2@example.com>" };
			},
		});

		expect((await send(env)).status).toBe(502);
		expect((await send(env)).status).toBe(202);
		expect(sent).toHaveLength(2);
	});

	it("replays reply, forward and schedule requests with the same key", async () => {
		const { env, sent, stubs } = makeFakeEnv();
		const stub: any = env.MAILBOX.get("alice@example.com");
		stub.rows.push({
			folder: "inbox",
			email: { id: "orig-1", sender: "dave@example.net", recipient: "alice@example.com", subject: "Hi", body: "hello", date: new Date().toISOString(), message_id: "m-orig", thread_id: "t-orig", read: 1, starred: 0 },
			attachments: [],
		});
		stub.scheduleEmail = vi.fn(async () => "sched-1");
		const ctx = () => fakeExecutionCtx().ctx;

		const reply = await app.request(`${BASE}/emails/orig-1/reply`, keyed("reply-1"), env, ctx());
		expect(reply.status).toBe(202);
		const replyAgain = await app.request(`${BASE}/emails/orig-1/reply`, keyed("reply-1"), env, ctx());
		expect(replyAgain.status).toBe(202);
		expect(replyAgain.headers.get("Idempotency-Replayed")).toBe("true");

		const forward = await app.request(`${BASE}/emails/orig-1/forward`, keyed("fwd-1"), env, ctx());
		expect(forward.status).toBe(202);
		const forwardAgain = await app.request(`${BASE}/emails/orig-1/forward`, keyed("fwd-1"), env, ctx());
		expect(forwardAgain.status).toBe(202);

		const scheduleBody = { kind: "compose", send_at: new Date(Date.now() + 3600_000).toISOString(), email: compose };
		const schedule = await app.request(`${BASE}/emails/schedule`, keyed("sched-1", scheduleBody), env, ctx());
		expect(schedule.status).toBe(201);
		const scheduleAgain = await app.request(`${BASE}/emails/schedule`, keyed("sched-1", scheduleBody), env, ctx());
		expect(scheduleAgain.status).toBe(201);
		expect(await scheduleAgain.json()).toEqual(await schedule.json());

		expect(sent).toHaveLength(2);
		expect(stub.scheduleEmail).toHaveBeenCalledTimes(1);
		expect(stubs["alice@example.com"].idempotencyKeys.size).toBe(3);
	});
});
