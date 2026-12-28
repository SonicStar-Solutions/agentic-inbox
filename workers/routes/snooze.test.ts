// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { app } from "../index";
import { fakeExecutionCtx, jsonPost, makeFakeEnv } from "../test-utils";

const BASE = "/api/v1/mailboxes/alice@example.com";
const later = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

function setup() {
	const { env, stubs } = makeFakeEnv();
	const stub = env.MAILBOX.get("alice@example.com");
	stub.rows.push(
		{ folder: "inbox", email: { id: "e1", thread_id: "t1", subject: "One", sender: "a@example.net", read: false }, attachments: [] },
		{ folder: "inbox", email: { id: "e2", thread_id: "t1", subject: "Two", sender: "a@example.net", read: false }, attachments: [] },
		{ folder: "inbox", email: { id: "e3", thread_id: "t2", subject: "Other", sender: "b@example.net", read: false }, attachments: [] },
	);
	return { env, stub, stubs };
}

const call = (env: any, path: string, init?: RequestInit) =>
	app.request(`${BASE}${path}`, init, env, fakeExecutionCtx().ctx);

describe("snooze API", () => {
	it("snoozes one email into the hidden folder and lists it", async () => {
		const { env, stub } = setup();
		const until = later();

		const res = await call(env, "/emails/e1/snooze", jsonPost({ until }));

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "snoozed", email_id: "e1", snooze_until: until });
		expect(stub.rows.find((r) => r.email.id === "e1")).toMatchObject({ folder: "snoozed", email: { read: true } });
		expect(stub.rows.find((r) => r.email.id === "e2")?.folder).toBe("inbox");

		const listed = (await (await call(env, "/snoozed")).json()) as any;
		expect(listed.snoozed).toEqual([
			{ email_id: "e1", thread_id: "t1", subject: "One", sender: "a@example.net", snooze_until: until },
		]);
	});

	it("snoozes only received mail in a thread, leaving Sent and Drafts alone", async () => {
		const { env, stub } = setup();
		stub.rows.push(
			{ folder: "sent", email: { id: "s1", thread_id: "t1", subject: "Re: One", sender: "alice@example.com", read: true }, attachments: [] },
			{ folder: "draft", email: { id: "d1", thread_id: "t1", subject: "Re: One", sender: "alice@example.com", read: true }, attachments: [] },
		);
		const res = await call(env, "/threads/t1/snooze", jsonPost({ until: later() }));

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ status: "snoozed", thread_id: "t1", count: 2 });
		expect(stub.rows.filter((r) => r.folder === "snoozed").map((r) => r.email.id)).toEqual(["e1", "e2"]);
		expect(stub.rows.find((r) => r.email.id === "e3")?.folder).toBe("inbox");
		expect(stub.rows.find((r) => r.email.id === "s1")?.folder).toBe("sent");
		expect(stub.rows.find((r) => r.email.id === "d1")?.folder).toBe("draft");
	});

	it("unsnoozing returns an email to the folder it was snoozed from", async () => {
		const { env, stub } = setup();
		stub.rows.push({ folder: "archive", email: { id: "a1", thread_id: "t9", subject: "Filed", sender: "a@example.net", read: true }, attachments: [] });
		await call(env, "/emails/a1/snooze", jsonPost({ until: later() }));
		expect(stub.rows.find((r) => r.email.id === "a1")?.folder).toBe("snoozed");

		const res = await call(env, "/snoozed/a1", { method: "DELETE" });

		expect(res.status).toBe(204);
		expect(stub.rows.find((r) => r.email.id === "a1")).toMatchObject({ folder: "archive", email: { read: false } });
	});

	it("unsnoozes immediately, returning the email to Inbox unread", async () => {
		const { env, stub } = setup();
		await call(env, "/emails/e1/snooze", jsonPost({ until: later() }));

		const res = await call(env, "/snoozed/e1", { method: "DELETE" });

		expect(res.status).toBe(204);
		expect(stub.rows.find((r) => r.email.id === "e1")).toMatchObject({ folder: "inbox", email: { read: false } });
		expect(await (await call(env, "/snoozed")).json()).toEqual({ snoozed: [] });
	});

	it("refuses to snooze messages that are not received mail", async () => {
		const { env, stub } = setup();
		stub.rows.push(
			{ folder: "sent", email: { id: "s1", thread_id: "t9", subject: "Sent", sender: "alice@example.com", read: true }, attachments: [] },
			{ folder: "draft", email: { id: "d1", thread_id: "t9", subject: "Draft", sender: "alice@example.com", read: true }, attachments: [] },
			{ folder: "trash", email: { id: "x1", thread_id: "t9", subject: "Trashed", sender: "a@example.net", read: true }, attachments: [] },
			{ folder: "snoozed", email: { id: "z1", thread_id: "t9", subject: "Already snoozed", sender: "a@example.net", read: true }, attachments: [] },
		);

		for (const id of ["s1", "d1", "x1", "z1"]) {
			expect((await call(env, `/emails/${id}/snooze`, jsonPost({ until: later() }))).status, id).toBe(404);
		}
		expect(stub.rows.find((r) => r.email.id === "s1")?.folder).toBe("sent");
		expect(stub.rows.find((r) => r.email.id === "d1")?.folder).toBe("draft");
		expect(stub.rows.find((r) => r.email.id === "x1")?.folder).toBe("trash");
		expect(stub.rows.find((r) => r.email.id === "z1")?.folder).toBe("snoozed");
		expect(stub.snoozed.size).toBe(0);
	});

	it("rejects invalid or past times with 400 and unknown targets with 404", async () => {
		const { env, stub } = setup();
		expect((await call(env, "/emails/e1/snooze", jsonPost({ until: "soon" }))).status).toBe(400);
		expect((await call(env, "/emails/e1/snooze", jsonPost({ until: new Date(Date.now() - 1000).toISOString() }))).status).toBe(400);
		expect((await call(env, "/emails/e1/snooze", jsonPost({}))).status).toBe(400);
		expect((await call(env, "/emails/nope/snooze", jsonPost({ until: later() }))).status).toBe(404);
		expect((await call(env, "/threads/nope/snooze", jsonPost({ until: later() }))).status).toBe(404);
		expect((await call(env, "/snoozed/nope", { method: "DELETE" })).status).toBe(404);
		expect(stub.snoozed.size).toBe(0);
	});
});
