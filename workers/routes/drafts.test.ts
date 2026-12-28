// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../index";
import { fakeExecutionCtx, jsonPost, makeFakeEnv } from "../test-utils";

const BASE = "/api/v1/mailboxes/alice@example.com/drafts";

const postDraft = (env: any, body: unknown) =>
	app.request(BASE, jsonPost(body), env, fakeExecutionCtx().ctx);

const putDraft = (env: any, id: string, body: unknown) =>
	app.request(`${BASE}/${id}`, { ...jsonPost(body), method: "PUT" }, env, fakeExecutionCtx().ctx);

beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("drafts", () => {
	it("POST creates a draft with a new id without deleting anything", async () => {
		const { env, stubs } = makeFakeEnv();

		const res = await postDraft(env, { to: "Bob@Example.net", subject: "Hi", body: "Hello" });

		expect(res.status).toBe(201);
		const body = (await res.json()) as any;
		expect(body.id).toBeTruthy();
		const stub = stubs["alice@example.com"];
		expect(stub.calls).toEqual(["upsertDraft"]);
		expect(stub.rows).toHaveLength(1);
		expect(stub.rows[0].folder).toBe("draft");
		expect(stub.rows[0].email).toMatchObject({
			id: body.id,
			subject: "Hi",
			recipient: "bob@example.net",
			body: "Hello",
			in_reply_to: null,
			thread_id: body.id,
		});
	});

	it("POST with draft_id updates the same draft and preserves thread fields", async () => {
		const { env, stubs } = makeFakeEnv();
		const first = (await (await postDraft(env, {
			to: "bob@example.net",
			subject: "First",
			body: "v1",
			in_reply_to: "orig-1",
			thread_id: "thread-1",
		})).json()) as any;
		const stub = stubs["alice@example.com"];
		stub.calls.length = 0;

		const res = await postDraft(env, { draft_id: first.id, subject: "Second", body: "v2" });

		expect(res.status).toBe(201);
		expect(((await res.json()) as any).id).toBe(first.id);
		expect(stub.calls).toEqual(["upsertDraft"]);
		expect(stub.rows).toHaveLength(1);
		expect(stub.rows[0].email).toMatchObject({
			id: first.id,
			subject: "Second",
			body: "v2",
			in_reply_to: "orig-1",
			thread_id: "thread-1",
		});
	});

	it("PUT /drafts/:id updates in place, keeping the id and thread fields", async () => {
		const { env, stubs } = makeFakeEnv();
		const created = (await (await postDraft(env, {
			subject: "Draft",
			body: "v1",
			in_reply_to: "orig-2",
			thread_id: "thread-2",
		})).json()) as any;
		const stub = stubs["alice@example.com"];
		stub.calls.length = 0;

		const res = await putDraft(env, created.id, { to: "carol@example.net", subject: "Edited", body: "v2" });

		expect(res.status).toBe(200);
		const body = (await res.json()) as any;
		expect(body.id).toBe(created.id);
		expect(stub.calls).toEqual(["upsertDraft"]);
		expect(stub.rows).toHaveLength(1);
		expect(stub.rows[0].email).toMatchObject({
			id: created.id,
			subject: "Edited",
			recipient: "carol@example.net",
			body: "v2",
			in_reply_to: "orig-2",
			thread_id: "thread-2",
		});
	});

	it("PUT /drafts/:id uses new thread fields when the client supplies them", async () => {
		const { env, stubs } = makeFakeEnv();
		const created = (await (await postDraft(env, { body: "v1" })).json()) as any;
		const stub = stubs["alice@example.com"];

		await putDraft(env, created.id, { body: "v2", in_reply_to: "orig-3", thread_id: "thread-3" });

		expect(stub.rows[0].email).toMatchObject({ in_reply_to: "orig-3", thread_id: "thread-3" });
	});

	it("refuses ids that are not drafts, on both POST and PUT, without deleting", async () => {
		const { env, stubs } = makeFakeEnv();
		env.MAILBOX.get("alice@example.com").upsertDraftResult = null;
		const stub = stubs["alice@example.com"];

		const putRes = await putDraft(env, "inbox-1", { subject: "x", body: "y" });
		expect(putRes.status).toBe(409);
		const postRes = await postDraft(env, { draft_id: "inbox-1", subject: "x", body: "y" });
		expect(postRes.status).toBe(409);

		expect(stub.calls).not.toContain("deleteEmail");
		expect(stub.rows).toHaveLength(0);
	});

	it("rejects invalid bodies with 400 and writes nothing", async () => {
		const { env, stubs } = makeFakeEnv();

		expect((await postDraft(env, { to: "bob@example.net" })).status).toBe(400);
		expect((await putDraft(env, "d1", { subject: "no body" })).status).toBe(400);

		expect(stubs["alice@example.com"]?.calls ?? []).toEqual([]);
	});

	it("leaves the existing draft untouched when the upsert fails", async () => {
		const { env, stubs } = makeFakeEnv();
		const created = (await (await postDraft(env, { subject: "Draft", body: "v1" })).json()) as any;
		const stub = stubs["alice@example.com"];
		stub.upsertDraftError = new Error("storage unavailable");

		const res = await putDraft(env, created.id, { subject: "Edited", body: "v2" });

		expect(res.status).toBe(500);
		expect(stub.calls).not.toContain("deleteEmail");
		expect(stub.rows).toHaveLength(1);
		expect(stub.rows[0].email).toMatchObject({ id: created.id, subject: "Draft", body: "v1" });
	});
});
