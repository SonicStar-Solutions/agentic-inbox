// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Email sending via Cloudflare Email Service binding.
 *
 * Uses the `send_email` Worker binding (`env.EMAIL.send()`) to send emails.
 *
 * See: https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
 */

export interface SendEmailParams {
	to: string | string[];
	from: string | { email: string; name: string };
	subject: string;
	html?: string;
	text?: string;
	cc?: string | string[];
	bcc?: string | string[];
	replyTo?: string | { email: string; name: string };
	attachments?: {
		content: string; // base64 encoded
		filename: string;
		type: string;
		disposition: "attachment" | "inline";
		contentId?: string;
	}[];
	headers?: Record<string, string>;
}

export type EmailTransport =
	| SendEmail
	| {
			RESEND_API_KEY?: string;
			RESEND_DOMAIN?: string;
			EMAIL?: SendEmail;
	  };

function formatAddress(addr: string | { email: string; name: string }): string {
	if (typeof addr === "string") return addr;
	return addr.name ? `${addr.name} <${addr.email}>` : addr.email;
}

/**
 * Send an email via Resend when `RESEND_API_KEY` is configured on the passed
 * env object, otherwise fall back to the Cloudflare Email Service binding.
 *
 * @param transport - Either a `SendEmail` binding or the Worker `env` object
 * @param params    - Email parameters (to, from, subject, body, etc.)
 * @returns The send result with messageId
 */
export async function sendEmail(
	transport: EmailTransport,
	params: SendEmailParams,
): Promise<{ messageId: string }> {
	if ("RESEND_API_KEY" in transport && transport.RESEND_API_KEY) {
		const payload: Record<string, unknown> = {
			to: params.to,
			from: formatAddress(params.from),
			subject: params.subject,
		};

		if (params.html) payload.html = params.html;
		if (params.text) payload.text = params.text;
		if (!params.html && !params.text) payload.html = '<div style="white-space:pre-wrap"></div>';
		if (params.cc) payload.cc = params.cc;
		if (params.bcc) payload.bcc = params.bcc;
		if (params.replyTo) payload.reply_to = formatAddress(params.replyTo);

		if (params.headers && Object.keys(params.headers).length > 0) {
			payload.headers = params.headers;
		}

		if (params.attachments && params.attachments.length > 0) {
			payload.attachments = params.attachments.map((att) => ({
				content: att.content,
				filename: att.filename,
				content_type: att.type,
				...(att.contentId ? { content_id: att.contentId } : {}),
			}));
		}

		const res = await fetch("https://api.resend.com/emails", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${transport.RESEND_API_KEY}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(payload),
		});

		if (!res.ok) {
			const errText = await res.text();
			throw new Error(`Resend API error (${res.status}): ${errText}`);
		}

		const data = (await res.json()) as { id?: string };
		return { messageId: data.id ?? "" };
	}

	const binding = "send" in transport ? transport : transport.EMAIL;
	if (!binding) {
		throw new Error("No email transport configured (missing RESEND_API_KEY and EMAIL binding)");
	}

	const message: Record<string, unknown> = {
		to: params.to,
		from: params.from,
		subject: params.subject,
	};

	if (params.html) message.html = params.html;
	if (params.text) message.text = params.text;
	// The binding rejects a message with no body content (#19), so a
	// subject-only send still needs an (empty) body part.
	if (!params.html && !params.text) message.html = '<div style="white-space:pre-wrap"></div>';
	if (params.cc) message.cc = params.cc;
	if (params.bcc) message.bcc = params.bcc;
	if (params.replyTo) message.replyTo = params.replyTo;

	if (params.headers && Object.keys(params.headers).length > 0) {
		message.headers = params.headers;
	}

	if (params.attachments && params.attachments.length > 0) {
		message.attachments = params.attachments.map((att) => ({
			// The API takes base64, but the binding writes `content` to the MIME
			// part as-is: a string would arrive as base64 text (#18). Decode first.
			content: Uint8Array.from(atob(att.content), (c) => c.charCodeAt(0)),
			filename: att.filename,
			type: att.type,
			disposition: att.disposition,
			...(att.contentId ? { contentId: att.contentId } : {}),
		}));
	}

	const result = await binding.send(message as any);
	// Some bindings (e.g. the local Miniflare simulation) resolve without a
	// result. The send itself succeeded, so don't treat that as a failure;
	// callers fall back to their generated Message-ID when this is empty.
	return { messageId: (result as { messageId?: string } | undefined)?.messageId ?? "" };
}
