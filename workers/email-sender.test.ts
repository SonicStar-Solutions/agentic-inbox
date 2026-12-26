// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { sendEmail } from "./email-sender";

describe("sendEmail attachments (#18)", () => {
	it("hands the binding decoded bytes, not the base64 text", async () => {
		let message: any;
		const binding = {
			async send(m: any) {
				message = m;
				return { messageId: "<m1@example.com>" };
			},
		} as unknown as SendEmail;

		// The 8-byte PNG signature: decodable, and recognisable byte for byte.
		const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const base64 = btoa(String.fromCharCode(...bytes));

		await sendEmail(binding, {
			to: "dave@example.net",
			from: "alice@example.com",
			subject: "with attachment",
			text: "see attached",
			attachments: [{ content: base64, filename: "dot.png", type: "image/png", disposition: "attachment" }],
		});

		expect(message.attachments).toHaveLength(1);
		expect(message.attachments[0].content).toBeInstanceOf(Uint8Array);
		expect(Array.from(message.attachments[0].content)).toEqual(Array.from(bytes));
		expect(message.attachments[0].filename).toBe("dot.png");
	});
});

describe("sendEmail body (#19)", () => {
	const capture = async (params: { html?: string; text?: string }) => {
		let message: any;
		const binding = {
			async send(m: any) {
				message = m;
				return { messageId: "<m1@example.com>" };
			},
		} as unknown as SendEmail;
		await sendEmail(binding, { to: "dave@example.net", from: "alice@example.com", subject: "s", ...params });
		return message;
	};

	it("gives the binding a non-empty body when both parts are empty", async () => {
		const message = await capture({ html: "", text: "" });
		expect(message.html || message.text).toBeTruthy();
	});

	it("gives the binding a non-empty body when no part is provided", async () => {
		const message = await capture({});
		expect(message.html || message.text).toBeTruthy();
	});

	it("keeps a real text body as text", async () => {
		const message = await capture({ text: "hello" });
		expect(message.text).toBe("hello");
		expect(message.html).toBeUndefined();
	});

	it("keeps a real html body as html", async () => {
		const message = await capture({ html: "<p>hello</p>" });
		expect(message.html).toBe("<p>hello</p>");
		expect(message.text).toBeUndefined();
	});
});

describe("sendEmail transport selection", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("uses env.EMAIL when present, even if RESEND_API_KEY is also set", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		const sent: any[] = [];
		const binding = {
			async send(m: any) {
				sent.push(m);
				return { messageId: "<cf-1@example.com>" };
			},
		} as unknown as SendEmail;

		const result = await sendEmail(
			{ EMAIL: binding, RESEND_API_KEY: "re_leftover_key" },
			{ to: "dave@example.net", from: "alice@example.com", subject: "Hi", text: "body" },
		);

		expect(result).toEqual({ messageId: "<cf-1@example.com>" });
		expect(sent).toHaveLength(1);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("uses Resend when EMAIL_PROVIDER is 'resend' even if env.EMAIL is present", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify({ id: "uuid-1" }), { status: 200 }))
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ id: "uuid-1", message_id: "<rfc-1@resend.dev>" }), { status: 200 }),
			);
		vi.stubGlobal("fetch", fetchMock);

		const binding = {
			async send() {
				throw new Error("should not call EMAIL binding");
			},
		} as unknown as SendEmail;

		const result = await sendEmail(
			{ EMAIL: binding, EMAIL_PROVIDER: "resend", RESEND_API_KEY: "re_explicit" },
			{ to: "dave@example.net", from: "alice@example.com", subject: "Hi", text: "body" },
		);

		expect(result).toEqual({ messageId: "<rfc-1@resend.dev>" });
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("throws when EMAIL_PROVIDER is 'resend' without RESEND_API_KEY", async () => {
		const binding = { async send() {} } as unknown as SendEmail;
		await expect(
			sendEmail(
				{ EMAIL: binding, EMAIL_PROVIDER: "resend" },
				{ to: "dave@example.net", from: "alice@example.com", subject: "Hi", text: "body" },
			),
		).rejects.toThrow("RESEND_API_KEY is missing");
	});
});

describe("sendEmail Resend adapter", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("quotes display names, passes base64 attachments, and fetches RFC message_id", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c",
						message_id: "<111-222-333@email.example.com>",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
		vi.stubGlobal("fetch", fetchMock);

		const result = await sendEmail(
			{ RESEND_API_KEY: "re_test_key" },
			{
				to: "dave@example.net",
				from: { email: "alice@example.com", name: 'Doe, "Alice" <ops>\\team' },
				replyTo: { email: "reply@example.com", name: "Reply,\r\nBox" },
				subject: "Hello Resend",
				cc: "cc@example.net",
				bcc: "bcc@example.net",
				headers: { "X-Test": "1" },
				attachments: [
					{
						content: "aGVsbG8=",
						filename: "note.txt",
						type: "text/plain",
						disposition: "attachment",
						contentId: "cid-1",
					},
				],
			},
		);

		expect(result).toEqual({ messageId: "<111-222-333@email.example.com>" });
		expect(fetchMock).toHaveBeenCalledTimes(2);

		const [postUrl, postInit] = fetchMock.mock.calls[0];
		expect(postUrl).toBe("https://api.resend.com/emails");
		expect(postInit.method).toBe("POST");
		expect(postInit.headers).toEqual({
			Authorization: "Bearer re_test_key",
			"Content-Type": "application/json",
		});

		const body = JSON.parse(postInit.body);
		expect(body).toEqual({
			to: "dave@example.net",
			from: '"Doe, \\"Alice\\" <ops>\\\\team" <alice@example.com>',
			reply_to: '"Reply, Box" <reply@example.com>',
			subject: "Hello Resend",
			html: '<div style="white-space:pre-wrap"></div>',
			cc: "cc@example.net",
			bcc: "bcc@example.net",
			headers: { "X-Test": "1" },
			attachments: [
				{
					content: "aGVsbG8=",
					filename: "note.txt",
					content_type: "text/plain",
					content_id: "cid-1",
				},
			],
		});

		const [getUrl, getInit] = fetchMock.mock.calls[1];
		expect(getUrl).toBe("https://api.resend.com/emails/4ef9a417-02e9-4d39-ad75-9611e0fcc33c");
		expect(getInit.method).toBe("GET");
		expect(getInit.headers).toEqual({ Authorization: "Bearer re_test_key" });
		expect(getInit.signal).toBeInstanceOf(AbortSignal);
	});

	it("warns with status and returns empty messageId when message_id lookup fails (e.g. send-only key)", async () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c" }), { status: 200 }),
			)
			.mockResolvedValueOnce(new Response("restricted_api_key", { status: 401 }));
		vi.stubGlobal("fetch", fetchMock);

		const result = await sendEmail(
			{ RESEND_API_KEY: "re_send_only" },
			{ to: "dave@example.net", from: "alice@example.com", subject: "Hi", text: "body" },
		);

		expect(result).toEqual({ messageId: "" });
		expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("HTTP 401"));
		warnSpy.mockRestore();
	});

	it("warns and does not fail the send if message_id lookup throws or times out", async () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c" }), { status: 200 }),
			)
			.mockRejectedValueOnce(new Error("network reset"));
		vi.stubGlobal("fetch", fetchMock);

		const result = await sendEmail(
			{ RESEND_API_KEY: "re_test_key" },
			{ to: "dave@example.net", from: "alice@example.com", subject: "Hi", text: "body" },
		);

		expect(result).toEqual({ messageId: "" });
		expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("network reset"));
		warnSpy.mockRestore();
	});

	it("throws descriptive error when Resend POST returns non-2xx", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response("invalid api key", { status: 403 }),
		);
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			sendEmail(
				{ RESEND_API_KEY: "re_bad" },
				{ to: "dave@example.net", from: "alice@example.com", subject: "Fail", text: "body" },
			),
		).rejects.toThrow("Resend API error (403): invalid api key");
	});
});
