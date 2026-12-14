// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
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
