// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../index";
import { fakeExecutionCtx, makeFakeEnv } from "../test-utils";

const BASE = "/api/v1/mailboxes/alice@example.com";
const headers = (list: string, post?: string) =>
	JSON.stringify([
		{ key: "subject", value: "Newsletter" },
		{ key: "list-unsubscribe", value: list },
		...(post ? [{ key: "list-unsubscribe-post", value: post }] : []),
	]);

function setup(rawHeaders?: string) {
	const { env, stubs } = makeFakeEnv();
	const stub = env.MAILBOX.get("alice@example.com");
	stub.rows.push({
		folder: "inbox",
		email: {
			id: "m1",
			subject: "Newsletter",
			sender: "news@example.com",
			recipient: "alice@example.com",
			body: "hello",
			date: new Date().toISOString(),
			read: 1,
			starred: 0,
			raw_headers: rawHeaders ?? null,
		},
		attachments: [],
	});
	stub.getThreadEmails = vi.fn(async () => [stub.rows[0].email]);
	return { env, stub, stubs };
}

const getEmail = (env: any) => app.request(`${BASE}/emails/m1`, {}, env, fakeExecutionCtx().ctx);
const getThread = (env: any) => app.request(`${BASE}/threads/t1`, {}, env, fakeExecutionCtx().ctx);
const unsubscribe = (env: any, id = "m1") =>
	app.request(`${BASE}/emails/${id}/unsubscribe`, { method: "POST" }, env, fakeExecutionCtx().ctx);

beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("List-Unsubscribe headers on email detail", () => {
	it("exposes parsed targets and the one-click flag on the email and its thread", async () => {
		const { env } = setup(
			headers("<https://lists.example.com/u/1>, <mailto:leave@lists.example.com>", "List-Unsubscribe=One-Click"),
		);

		const email = (await (await getEmail(env)).json()) as any;
		expect(email.list_unsubscribe).toEqual(["https://lists.example.com/u/1", "mailto:leave@lists.example.com"]);
		expect(email.list_unsubscribe_post).toBe(true);

		const thread = (await (await getThread(env)).json()) as any[];
		expect(thread[0].list_unsubscribe).toEqual(email.list_unsubscribe);
		expect(thread[0].list_unsubscribe_post).toBe(true);
	});

	it("returns null / false when the message has no unsubscribe header", async () => {
		const { env } = setup(headers("<mailto:leave@example.com>"));
		const email = (await (await getEmail(env)).json()) as any;
		expect(email.list_unsubscribe).toEqual(["mailto:leave@example.com"]);
		expect(email.list_unsubscribe_post).toBe(false);

		const { env: plain } = setup();
		const plainEmail = (await (await getEmail(plain)).json()) as any;
		expect(plainEmail.list_unsubscribe).toBeNull();
		expect(plainEmail.list_unsubscribe_post).toBe(false);
	});
});

describe("POST /emails/:id/unsubscribe", () => {
	it("performs an RFC 8058 one-click POST when advertised", async () => {
		const { env } = setup(headers("<https://lists.example.com/u/1>", "List-Unsubscribe=One-Click"));
		const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const res = await unsubscribe(env);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "unsubscribed", method: "one-click" });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://lists.example.com/u/1");
		expect(init.method).toBe("POST");
		expect(init.body).toBe("List-Unsubscribe=One-Click");
		expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/x-www-form-urlencoded");
	});

	it("returns 502 when the one-click request fails", async () => {
		const { env } = setup(headers("<https://lists.example.com/u/1>", "List-Unsubscribe=One-Click"));
		vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));
		expect((await unsubscribe(env)).status).toBe(502);

		vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
		expect((await unsubscribe(env)).status).toBe(502);
	});

	it("blocks a redirect from a public one-click URL to a private address without following it", async () => {
		const { env } = setup(headers("<https://lists.example.com/u/1>", "List-Unsubscribe=One-Click"));
		const fetchMock = vi.fn(async () => new Response(null, { status: 307, headers: { location: "http://127.0.0.1/admin" } }));
		vi.stubGlobal("fetch", fetchMock);

		const res = await unsubscribe(env);

		expect(res.status).toBe(400);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe("manual");
	});

	it("blocks a redirect to an IPv4-mapped IPv6 loopback address", async () => {
		const { env } = setup(headers("<https://lists.example.com/u/1>", "List-Unsubscribe=One-Click"));
		const fetchMock = vi.fn(async () => new Response(null, { status: 307, headers: { location: "http://[::ffff:127.0.0.1]/admin" } }));
		vi.stubGlobal("fetch", fetchMock);

		const res = await unsubscribe(env);

		expect(res.status).toBe(400);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("blocks an initial IPv4-mapped IPv6 loopback URL without fetching", async () => {
		const { env } = setup(headers("<http://[::ffff:127.0.0.1]/unsub>", "List-Unsubscribe=One-Click"));
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		expect((await unsubscribe(env)).status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("follows a redirect to another public URL, checking each hop", async () => {
		const { env } = setup(headers("<https://lists.example.com/u/1>", "List-Unsubscribe=One-Click"));
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: "https://lists.example.com/u/2" } }))
			.mockResolvedValueOnce(new Response("ok", { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const res = await unsubscribe(env);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "unsubscribed", method: "one-click" });
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[0]).toBe("https://lists.example.com/u/2");
		expect((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body).toBe("List-Unsubscribe=One-Click");
	});

	it("stops after too many redirects with 502", async () => {
		const { env } = setup(headers("<https://lists.example.com/u/1>", "List-Unsubscribe=One-Click"));
		const fetchMock = vi.fn(async () => new Response(null, { status: 307, headers: { location: "https://lists.example.com/loop" } }));
		vi.stubGlobal("fetch", fetchMock);

		expect((await unsubscribe(env)).status).toBe(502);
		expect(fetchMock).toHaveBeenCalledTimes(4);
	});

	it("returns the link for a manual flow when one-click is not advertised", async () => {
		const { env } = setup(headers("<https://lists.example.com/u/1>"));
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		const res = await unsubscribe(env);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "manual", method: "link", url: "https://lists.example.com/u/1" });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("returns the mailto target when only email unsubscribe is offered", async () => {
		const { env } = setup(headers("<mailto:leave@lists.example.com?subject=unsubscribe>"));

		const res = await unsubscribe(env);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			status: "manual",
			method: "email",
			url: "mailto:leave@lists.example.com?subject=unsubscribe",
		});
	});

	it("blocks one-click requests to local or private addresses without fetching", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		for (const target of ["http://127.0.0.1/unsub", "http://169.254.169.254/latest", "http://localhost/unsub", "http://10.0.0.1/u"]) {
			const { env } = setup(headers(`<${target}>`, "List-Unsubscribe=One-Click"));
			const res = await unsubscribe(env);
			expect(res.status).toBe(400);
		}
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("returns 404 for an unknown email and 400 when there is no unsubscribe header", async () => {
		const { env } = setup();
		expect((await unsubscribe(env, "nope")).status).toBe(404);
		expect((await unsubscribe(env)).status).toBe(400);
	});
});
