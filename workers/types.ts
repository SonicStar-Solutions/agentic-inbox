// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

export interface Env extends Cloudflare.Env {
	POLICY_AUD: string;
	TEAM_DOMAIN: string;
	/** Resend API key for outbound email delivery when `EMAIL` binding is absent. */
	RESEND_API_KEY?: string;
	/** Resend verified sending domain. */
	RESEND_DOMAIN?: string;
	/** Optional Cloudflare Email Service binding (unused when using Resend). */
	EMAIL?: SendEmail;
	/** Optional comma-separated IMAP ports the importer may connect to (default 993,143). */
	IMPORT_ALLOWED_PORTS?: string;
}
