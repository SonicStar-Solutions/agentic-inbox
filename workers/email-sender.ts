// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Outbound email delivery via Cloudflare Email Service (`env.EMAIL`) or Resend.
 *
 * Defaults to Cloudflare's `send_email` binding whenever present. To send via
 * Resend instead (for example on Workers Free where `send_email` is limited to
 * verified recipients), set `EMAIL_PROVIDER="resend"` and `RESEND_API_KEY`, or
 * omit the `send_email` binding and set `RESEND_API_KEY`.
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
			EMAIL_PROVIDER?: string;
			RESEND_API_KEY?: string;
			EMAIL?: SendEmail;
	  };

function formatAddress(addr: string | { email: string; name: string }): string {
	if (typeof addr === "string") return addr;
	const cleaned = addr.name.replace(/[\r\n]+/g, " ").trim();
	if (!cleaned) return addr.email;
	const escaped = cleaned.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
	return `"${escaped}" <${addr.email}>`;
}

const RESEND_LOOKUP_TIMEOUT_MS = 3000;

async function lookupResendMessageId(apiKey: string, emailId: string): Promise<string> {
	try {
		const res = await fetch(`https://api.resend.com/emails/${encodeURIComponent(emailId)}`, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${apiKey}`,
			},
			signal: AbortSignal.timeout(RESEND_LOOKUP_TIMEOUT_MS),
		});
		if (!res.ok) {
			console.warn(
				`Resend message_id lookup failed (HTTP ${res.status}); falling back to generated Message-ID`,
			);
			return "";
		}
		const data = (await res.json()) as { message_id?: string | null };
		const messageId = typeof data.message_id === "string" ? data.message_id.trim() : "";
		if (!messageId) {
			console.warn(
				"Resend message_id lookup returned no message_id; falling back to generated Message-ID",
			);
		}
		return messageId;
	} catch (e) {
		console.warn(
			`Resend message_id lookup error (${(e as Error)?.message || String(e)}); falling back to generated Message-ID`,
		);
		return "";
	}
}

async function sendViaResend(
	apiKey: string,
	params: SendEmailParams,
): Promise<{ messageId: string }> {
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
			Authorization: `Bearer ${apiKey}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(payload),
	});

	if (!res.ok) {
		const errText = await res.text();
		throw new Error(`Resend API error (${res.status}): ${errText}`);
	}

	const data = (await res.json()) as { id?: string };
	// Resend's POST response returns an internal UUID (`id`), not the RFC 5322
	// Message-ID header. Look up `message_id` best-effort so threading matches
	// replies; if lookup fails, return "" so callers fall back to their generated
	// Message-ID without reporting a delivered send as failed.
	const messageId = data.id ? await lookupResendMessageId(apiKey, data.id) : "";
	return { messageId };
}

/**
 * Send an email using Cloudflare Email Service or Resend.
 *
 * Transport resolution:
 * - A raw `SendEmail` binding is used directly.
 * - `EMAIL_PROVIDER="resend"` explicitly selects Resend (requires `RESEND_API_KEY`).
 * - `EMAIL_PROVIDER="cloudflare"` explicitly selects `env.EMAIL`.
 * - Otherwise, `env.EMAIL` is preferred whenever present so a leftover
 *   `RESEND_API_KEY` never silently overrides the Cloudflare binding; Resend is
 *   used only when `env.EMAIL` is absent and `RESEND_API_KEY` is set.
 *
 * @param transport - Either a `SendEmail` binding or the Worker `env` object
 * @param params    - Email parameters (to, from, subject, body, etc.)
 * @returns The send result with the provider's RFC Message-ID (or `""` if unavailable)
 */
export async function sendEmail(
	transport: EmailTransport,
	params: SendEmailParams,
): Promise<{ messageId: string }> {
	let binding: SendEmail | undefined;
	if ("send" in transport) {
		binding = transport;
	} else {
		const provider = transport.EMAIL_PROVIDER?.trim().toLowerCase();
		if (provider && provider !== "cloudflare" && provider !== "resend") {
			throw new Error(`Unsupported EMAIL_PROVIDER: ${transport.EMAIL_PROVIDER}`);
		}
		if (provider === "resend") {
			if (!transport.RESEND_API_KEY) {
				throw new Error("EMAIL_PROVIDER is set to 'resend' but RESEND_API_KEY is missing");
			}
			return sendViaResend(transport.RESEND_API_KEY, params);
		}
		if (provider === "cloudflare") {
			if (!transport.EMAIL) {
				throw new Error("EMAIL_PROVIDER is set to 'cloudflare' but EMAIL binding is missing");
			}
			binding = transport.EMAIL;
		} else if (transport.EMAIL) {
			binding = transport.EMAIL;
		} else if (transport.RESEND_API_KEY) {
			return sendViaResend(transport.RESEND_API_KEY, params);
		}
	}

	if (!binding) {
		throw new Error("No email transport configured (missing EMAIL binding and RESEND_API_KEY)");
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
