// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it, vi } from "vitest";
import { app } from "../index";
import { fakeExecutionCtx, jsonPost, makeFakeEnv, makeFakeMailboxStub } from "../test-utils";

const email = { to: "dave@example.net", from: "alice@example.com", subject: "Hi", text: "hello" };
const attachment = { content: "QQ==", filename: "note.txt", type: "text/plain", disposition: "attachment" as const };
const inAnHour = () => new Date(Date.now() + 3600_000).toISOString();

function setup() {
	const stub: any = makeFakeMailboxStub();
	stub.scheduleEmail = vi.fn(async () => "id");
	stub.listScheduled = vi.fn(async () => [{ id: "s1", subject: "Hi", status: "pending" }]);
	stub.cancelScheduled = vi.fn(async (id: string) => (id === "s1" ? [] : null));
	return { stub, ...makeFakeEnv({ stubs: { "alice@example.com": stub } }) };
}
const call = (env: any, path: string, init?: RequestInit) =>
	app.request(`/api/v1/mailboxes/alice@example.com${path}`, init, env, fakeExecutionCtx().ctx);

describe("scheduled sends API (#89)", () => {
	it("schedules a message", async () => {
		const { stub, env } = setup();
		const res = await call(env, "/emails/schedule", jsonPost({ kind: "compose", send_at: inAnHour(), email }));
		expect(res.status).toBe(201);
		expect(stub.scheduleEmail).toHaveBeenCalledOnce();
		expect(stub.scheduleEmail.mock.calls[0][0]).toMatchObject({ mailboxId: "alice@example.com", attachments: [] });
	});

	it("rejects a bad time and a foreign sender", async () => {
		const { stub, env } = setup();
		expect((await call(env, "/emails/schedule", jsonPost({ kind: "compose", send_at: new Date(Date.now() + 5000).toISOString(), email }))).status).toBe(400);
		expect((await call(env, "/emails/schedule", jsonPost({ kind: "compose", send_at: inAnHour(), email: { ...email, from: "bob@example.com" } }))).status).toBe(400);
		expect(stub.scheduleEmail).not.toHaveBeenCalled();
	});

	it("stores scheduled attachment bytes in R2 and keeps only metadata in the job", async () => {
		const { stub, env, objects } = setup();
		const res = await call(env, "/emails/schedule", jsonPost({ kind: "compose", send_at: inAnHour(), email: { ...email, attachments: [attachment] } }));
		expect(res.status).toBe(201);
		const { id } = (await res.json()) as any;
		const job = stub.scheduleEmail.mock.calls[0][0];
		expect(job.request.email.attachments).toEqual([]);
		expect(job.attachments).toHaveLength(1);
		expect(job.attachments[0]).toMatchObject({ filename: "note.txt", type: "text/plain", disposition: "attachment" });
		expect(job.attachments[0].key).toContain(`attachments/scheduled/${id}/`);
		expect(objects.get(job.attachments[0].key)).toBeInstanceOf(Uint8Array);
		expect(Array.from(objects.get(job.attachments[0].key) as Uint8Array)).toEqual([65]);
	});

	it("rejects invalid base64 attachment content with 400 and stores nothing", async () => {
		const { stub, env, objects } = setup();
		const bad = { content: "not base64!!!", filename: "bad.txt", type: "text/plain", disposition: "attachment" as const };
		const res = await call(env, "/emails/schedule", jsonPost({ kind: "compose", send_at: inAnHour(), email: { ...email, attachments: [bad] } }));
		expect(res.status).toBe(400);
		expect(((await res.json()) as any).error).toMatch(/base64/);
		expect(stub.scheduleEmail).not.toHaveBeenCalled();
		expect([...objects.keys()].filter((k) => k.startsWith("attachments/scheduled/"))).toEqual([]);
	});

	it("deletes stored attachment bytes when scheduling fails", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { stub, env, objects } = setup();
		stub.scheduleEmail.mockRejectedValueOnce(new Error("storage down"));
		const res = await call(env, "/emails/schedule", jsonPost({ kind: "compose", send_at: inAnHour(), email: { ...email, attachments: [attachment] } }));
		expect(res.status).toBe(500);
		expect([...objects.keys()].filter((k) => k.startsWith("attachments/scheduled/"))).toEqual([]);
		vi.restoreAllMocks();
	});

	it("deletes scheduled attachment bytes when a scheduled send is cancelled", async () => {
		const { stub, env, objects } = setup();
		stub.cancelScheduled.mockResolvedValueOnce(["attachments/scheduled/s1/a/note.txt"]);
		objects.set("attachments/scheduled/s1/a/note.txt", new Uint8Array([65]));

		const res = await call(env, "/scheduled/s1", { method: "DELETE" });

		expect(res.status).toBe(204);
		expect(objects.has("attachments/scheduled/s1/a/note.txt")).toBe(false);
	});

	it("lists and cancels", async () => {
		const { env } = setup();
		expect(((await (await call(env, "/scheduled")).json()) as any).scheduled).toHaveLength(1);
		expect((await call(env, "/scheduled/s1", { method: "DELETE" })).status).toBe(204);
		expect((await call(env, "/scheduled/nope", { method: "DELETE" })).status).toBe(404);
	});
});
