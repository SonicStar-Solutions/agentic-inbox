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

describe("sendEmail Resend adapter", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("posts formatted payload with base64 attachments and returns Resend message id", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ id: "resend_msg_123" }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
		vi.stubGlobal("fetch", fetchMock);

		const result = await sendEmail(
			{ RESEND_API_KEY: "re_test_key" },
			{
				to: "dave@example.net",
				from: { email: "alice@example.com", name: "Alice" },
				replyTo: { email: "reply@example.com", name: "Reply Box" },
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

		expect(result).toEqual({ messageId: "resend_msg_123" });
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("https://api.resend.com/emails");
		expect(init.method).toBe("POST");
		expect(init.headers).toEqual({
			Authorization: "Bearer re_test_key",
			"Content-Type": "application/json",
		});

		const body = JSON.parse(init.body);
		expect(body).toEqual({
			to: "dave@example.net",
			from: "Alice <alice@example.com>",
			reply_to: "Reply Box <reply@example.com>",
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
	});

	it("throws descriptive error when Resend returns non-2xx", async () => {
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
