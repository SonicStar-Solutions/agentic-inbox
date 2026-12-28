// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

export interface Env extends Cloudflare.Env {
	POLICY_AUD: string;
	TEAM_DOMAIN: string;
	/** Optional outbound email provider override (`"cloudflare"` or `"resend"`). */
	EMAIL_PROVIDER?: string;
	/** Resend API key used when `EMAIL_PROVIDER="resend"` or the `EMAIL` binding is absent. */
	RESEND_API_KEY?: string;
	/** Optional comma-separated IMAP ports the importer may connect to (default 993,143). */
	IMPORT_ALLOWED_PORTS?: string;
	/** Set to "false" or "0" to disable the AI agent and auto-draft. Default on. */
	ENABLE_AI_AGENT?: string | boolean;
	/** Set to "false" or "0" to disable the MCP server at /mcp. Default on. */
	ENABLE_MCP?: string | boolean;
	/** Version string reported by GET /api/v1/config. Defaults to "0.0.0-dev". */
	APP_VERSION?: string;
}
