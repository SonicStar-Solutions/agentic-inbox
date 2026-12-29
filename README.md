<div align="center">
  <h1>Agentic Inbox</h1>
  <p><em>A self-hosted email client with an AI agent, running entirely on Cloudflare Workers</em></p>
</div>

Agentic Inbox lets you send, receive, and manage emails through a modern web interface -- all powered by your own Cloudflare account. Incoming emails arrive via [Cloudflare Email Routing](https://developers.cloudflare.com/email-routing/), each mailbox is isolated in its own [Durable Object](https://developers.cloudflare.com/durable-objects/) with a SQLite database, and attachments are stored in [R2](https://developers.cloudflare.com/r2/).

An **AI-powered Email Agent** can read your inbox, search conversations, and draft replies -- built with the [Cloudflare Agents SDK](https://developers.cloudflare.com/agents/) and [Workers AI](https://developers.cloudflare.com/workers-ai/).

![Agentic Inbox screenshot](./demo_app.png)


Read the blog post to learn more about Cloudflare Email Service and how to use it with the Agents SDK, MCP, and from the Wrangler CLI: [Email for Agents](https://blog.cloudflare.com/email-for-agents/).

## How to setup

**Important**: Clicking the 'Deploy to Cloudflare' button is only one part of the setup. You must follow the **After deploying** steps as well. For a full step-by-step guide with screenshots, refer to this comment: 
https://github.com/cloudflare/agentic-inbox/issues/4#issuecomment-4269118513

### To set up

1. Deploy to Cloudflare. The deploy flow will automatically provision R2, Durable Objects, and Workers AI. You'll be prompted for **DOMAINS**, which is the domain (yourdomain.com) you want to receive emails for (email@yourdomain.com).

     [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cloudflare/agentic-inbox)

2. **Configure Cloudflare Access** -- Enable [one-click Cloudflare Access](https://developers.cloudflare.com/changelog/post/2025-10-03-one-click-access-for-workers/) on your Worker under Settings > Domains & Routes. The modal will show your `POLICY_AUD` and `TEAM_DOMAIN` values. `TEAM_DOMAIN` can be either your Access team URL or the full `.../cdn-cgi/access/certs` URL. **You must set these as secrets for your Worker.**
3. **Set up Email Routing** -- In the Cloudflare dashboard, go to your domain > Email Routing and create a catch-all rule that forwards to this Worker
4. **Enable Email Service** -- The worker needs the `send_email` binding to send outbound emails. See [Email Service docs](https://developers.cloudflare.com/email-routing/email-workers/send-email-workers/)
5. **Create a mailbox** -- Visit your deployed app and create a mailbox for any address on your domain (e.g. `hello@example.com`)

### Troubleshooting Access

1. If you see `Invalid or expired Access token`, that usually means `POLICY_AUD` or `TEAM_DOMAIN` secrets are incorrect.
   * Resolution: [turn Access off and back on for the Worker to get the Access modal again](https://developers.cloudflare.com/changelog/post/2025-10-03-one-click-access-for-workers/), then reset your Worker secrets to the latest `POLICY_AUD` and `TEAM_DOMAIN` values shown there.
2. If you see `Cloudflare Access must be configured in production`, this application is intentionally enforcing Cloudflare Access so your inbox is not exposed to anyone on the internet.
   * Resolution: enable Access using [one-click Cloudflare Access for Workers](https://developers.cloudflare.com/changelog/post/2025-10-03-one-click-access-for-workers/), then set the `POLICY_AUD` and `TEAM_DOMAIN` Worker secrets from the modal values.
3. If you still see `Invalid or expired Access token` right after enabling Access, the values that were auto-populated as secrets may not be correct. Copy `POLICY_AUD` and `TEAM_DOMAIN` from the Access modal and **re-save them yourself** (rotate the secrets).
4. If you can't find **Domains & Routes** in the dashboard, the Access toggles may now live in the Worker's **Domains** section: enable the Access checkboxes there and set the policy to *Restricted*.
5. There is no sign-up page. The only way in is through your Cloudflare Access policy, so add your own email (or group) to the Access policy for the Worker.
6. If the Deploy button fails with HTTP 400 and "GitHub authorization has expired", [reinstall the Cloudflare GitHub app](https://developers.cloudflare.com/pages/configuration/git-integration/github-integration/#reinstall-the-cloudflare-github-app) with access to your account, or fork this repo and deploy your fork.

### Troubleshooting sending and the agent

- **Sending fails or mail never arrives.** Outbound mail defaults to [Email Service](https://developers.cloudflare.com/email-service/), which has its own [plan requirements and limits](https://developers.cloudflare.com/email-service/platform/pricing/) (for example, sending to arbitrary recipients needs a paid Workers plan). If the service rejects a message, the app now reports the error and does not file the message in Sent. Receiving only needs Email Routing.
- **Sending via Resend (optional).** To send outbound mail through [Resend](https://resend.com/) instead of Cloudflare Email Service (for example on Workers Free), set `EMAIL_PROVIDER=resend` and the `RESEND_API_KEY` secret on your Worker (or remove the `send_email` binding from `wrangler.jsonc` and set `RESEND_API_KEY`). Cloudflare's `EMAIL` binding stays the default whenever present, so an unused `RESEND_API_KEY` will not silently override it. Note: reply threading is not yet supported for Resend-sent messages (Resend dispatches asynchronously and assigns its own `Message-ID`, so Sent stores a locally generated fallback).
- **The agent does not respond.** The agent needs the Workers AI binding. Check `wrangler tail` for `Auto-draft trigger failed` or Workers AI errors. Auto-drafts are skipped for emails the prompt-injection scanner flags, and for emails the agent decides need no reply (it logs `Skipped: <reason>` in the agent chat).
- **Attachments.** Inbound attachments are stored in R2 and downloadable from the message. Outbound attachments are sent inline (subject to email provider size limits).
- **MCP.** The `/mcp` endpoint is behind the same Access check as the app. MCP clients must authenticate through Access, for example with an [Access service token](https://developers.cloudflare.com/cloudflare-one/identity/service-tokens/) (`CF-Access-Client-Id` / `CF-Access-Client-Secret` headers) allowed by your Access policy.

## Features

- **Full email client** — Send and receive emails via Cloudflare Email Routing with a rich text composer, reply/forward threading, folder organization, search, and attachments
- **Per-mailbox isolation** — Each mailbox runs in its own Durable Object with SQLite storage and R2 for attachments
- **Built-in AI agent** — Side panel with 9 email tools for reading, searching, drafting, and sending
- **Auto-draft on new email** — Agent automatically reads inbound emails and generates draft replies, always requiring explicit confirmation before sending
- **AI compose rewrite** — Rewrite a draft in the composer (fix grammar, more formal, make concise, expand); the app shows the change with an Undo action and keeps signatures and quoted replies untouched
- **Everyday client features** — Labels, bulk actions, keyboard shortcuts (press ?), dark mode, undo send, send later (a Scheduled page), recipient autocomplete, aliases with a From picker, full-text search grouped by conversation, folder rename/delete, remote images blocked by default, quoted-text folding, link warnings, PDF preview, and live updates
- **Configurable and persistent** — Custom system prompts per mailbox, persistent chat history, streaming markdown responses, and tool call visibility

## Stack

- **Frontend:** React 19, React Router v7, Tailwind CSS, Zustand, TipTap, `@cloudflare/kumo`
- **Backend:** Hono, Cloudflare Workers, Durable Objects (SQLite), R2, Email Routing
- **AI Agent:** Cloudflare Agents SDK (`AIChatAgent`), AI SDK v6, Workers AI (default `@cf/moonshotai/kimi-k2.5`, [configurable](#ai-models)), `react-markdown` + `remark-gfm`
- **Auth:** Cloudflare Access JWT validation (required outside local development)

## Getting Started

```bash
npm install
npm run dev
```

### Configuration

1. Set your domain in `wrangler.jsonc`
2. Create an R2 bucket named `agentic-inbox`: `wrangler r2 bucket create agentic-inbox`

### Seeding local mail

Local development has no inbound mail path: sending stores only the sender's Sent copy, so a merged inbox needs seeded messages. With `npm run dev` running and 2–3 mailboxes already created on one domain, run:

```bash
node scripts/seed-dev-mail.mjs --domain example.com --count 36
```

The script posts generated RFC 822 messages to `POST /api/v1/dev/inbound`, a route registered only in the Vite dev server (`import.meta.env.DEV`) that calls the normal inbound handler (`receiveEmail`); it is not present in production builds. The seeded mail spans the domain's mailboxes, dates, threads, attachments and read/starred state for trying `/domain/:domain/emails/inbox`. Use `--help` for options.

### Deploy

```bash
npm run deploy
```

### Multiple domains

`DOMAINS` accepts a comma-separated list, for example `"DOMAINS": "example.com,example.org"` in `wrangler.jsonc`. The home page then shows a domain picker when you create a mailbox, and the API rejects mailboxes on domains that are not listed. Enable Email Routing (and Email Service for sending) on **each** domain and point each catch-all rule at this Worker; mail is routed to the mailbox matching the SMTP envelope recipient.

### Feature flags and version

`GET /api/v1/config` reports the deployment's domains, allowed addresses, capabilities and version:

```json
{
  "domains": ["example.com"],
  "emailAddresses": [],
  "features": { "aiAgent": true, "mcp": true },
  "version": "1.0.0"
}
```

- `ENABLE_AI_AGENT` — defaults to on. Set to `false` or `0` to disable the AI agent, auto-draft triggers and the `/agents/*` routes. It also reports disabled when the `AI` or `EMAIL_AGENT` binding is missing.
- `ENABLE_MCP` — defaults to on. Set to `false` or `0` to disable `/mcp`. It also reports disabled when the `EMAIL_MCP` binding is missing.
- `APP_VERSION` — optional string returned as `version`. Defaults to `0.0.0-dev`.

Disabled routes return `404`.

### Using the HTTP API from scripts and other apps

Everything the web app does goes through `/api/v1`, which is protected by Cloudflare Access like the rest of the app. For scripts, servers or mobile apps, use an [Access service token](https://developers.cloudflare.com/cloudflare-one/identity/service-tokens/):

1. In Zero Trust, create a service token and copy the Client ID and Secret.
2. Add a policy with action **Service Auth** that includes that token to the Access application for your Worker.
3. Send the token on every request:

```bash
H1="CF-Access-Client-Id: <client-id>"; H2="CF-Access-Client-Secret: <client-secret>"
BASE=https://your-worker.example.com/api/v1

# read: list the inbox, or fetch one message
curl -H "$H1" -H "$H2" "$BASE/mailboxes/hello@example.com/emails?folder=inbox"
curl -H "$H1" -H "$H2" "$BASE/mailboxes/hello@example.com/emails/<id>"

# send (the `from` address must be the mailbox itself)
curl -H "$H1" -H "$H2" -H "Content-Type: application/json"   -d '{"to":"you@example.net","from":"hello@example.com","subject":"Hi","text":"Hello"}'   "$BASE/mailboxes/hello@example.com/emails"
```

A rejected send returns `502` with the provider error, and a rate-limited one returns `429`. The `/mcp` endpoint accepts the same headers. As with the web app, a valid token can reach every mailbox.

`POST .../emails`, `.../reply`, `.../forward` and `.../emails/schedule` accept an optional `Idempotency-Key` header. A retry with the same key and body within 24 hours returns the original response instead of sending again; reusing a key with a different request returns `409`, and a duplicate that arrives while the first request is still in progress also returns `409`.

### Aliases and sending later

- **Aliases:** add extra addresses in Settings, on one of your `DOMAINS`. Also route each alias to this Worker in Email Routing (a catch-all rule already does). Mail to an alias lands in the owning mailbox, and the composer gets a From picker.
- **Send later:** scheduled messages are sent by a Durable Object alarm, so they go out even with the browser closed. Attachments are stored in R2 until the message sends (or is cancelled) and are limited to 25 MB in total. Pending and failed items are on the Scheduled page.
- **Undo send:** a sent message is held for 8 seconds in the browser. Closing the tab in that window cancels it (the tab asks first).

### Auto-delete (retention)

A daily cron (`triggers.crons` in `wrangler.jsonc`, 03:00 UTC) permanently deletes mail older than a retention period, in every folder except Drafts, along with its attachments. Scheduled sends are not touched.

- **Default:** never (0): nothing is deleted until a domain or mailbox sets a retention.
- **Per domain:** `GET/PUT /api/v1/domains/:domain/settings` with `{ "retentionDays": 90 }`, stored in R2 at `domains/<domain>.json`.
- **Per mailbox:** a `retentionDays` number in the mailbox settings. Leave it unset (or `null`) to follow the domain default.
- **Keep forever:** `0`, at either level.

### Importing mail from another provider

Open a mailbox and choose **Import mail** in the sidebar (or Settings). Pick your old provider, enter your IMAP username and password, press **Connect**, review where each folder's mail should go, then **Start import**.

- **Providers:** presets for Gmail / Google Workspace, iCloud, Yahoo, Fastmail, Purelymail and Zoho, or enter any IMAP server. Gmail, iCloud and Yahoo need an **app password**, not your normal password. Microsoft 365 and Outlook.com no longer allow password IMAP, so they can't be imported this way.
- **It runs in the background.** A Durable Object copies the mail a few messages at a time, so you can close the tab. Progress, a time estimate and any failures are on the Import page; you can cancel at any time.
- **Your old account is only read.** Nothing is deleted, moved or marked as read there.
- **Safe to repeat.** Messages already in the mailbox (matched by `Message-ID`) are skipped, and a later import from the same account only copies new mail. Gmail's "All Mail" is imported last, so each message is stored once.
- **Imported mail is history.** It keeps its original date, read and starred state, doesn't trigger the AI agent, and old replies without threading headers are grouped by subject only when they're within 30 days of the conversation and share a participant.
- **Your password** is kept only while the import runs and is deleted when it stops (done, cancelled or failed). It is never returned by the API or logged. Failed messages are listed by folder and number only; **Retry failed** asks for the password again.
- **Limits:** messages over 25 MB are skipped and listed as failures. The Worker only connects to ports 993 (TLS) and 143 (STARTTLS) on public host names; set the optional `IMPORT_ALLOWED_PORTS` variable (for example `"993,143,1993"`) to allow others.

The same controls are in the HTTP API under `/api/v1/mailboxes/:mailboxId/import/imap/`: `POST test`, `POST start`, `GET status`, `POST cancel`, `POST retry-failed` and `POST dismiss-failures`.

### AI models

Models are defined in `workers/lib/models.ts`. Override any of them with a Worker var (see the commented examples in `wrangler.jsonc`) without changing code:

| Role | Variable | Default |
| --- | --- | --- |
| Agent chat | `AI_MODEL_AGENT` | `@cf/moonshotai/kimi-k2.5` |
| Auto-draft | `AI_MODEL_AUTO_DRAFT` | `@cf/moonshotai/kimi-k2.5` |
| Prompt-injection scanner | `AI_MODEL_INJECTION_SCANNER` | `@cf/zai-org/glm-4.7-flash` |
| Draft verifier | `AI_MODEL_DRAFT_VERIFIER` | `@cf/meta/llama-4-scout-17b-16e-instruct` |
| Compose rewrite | `AI_MODEL_COMPOSE_REWRITE` | `@cf/zai-org/glm-4.7-flash` |

Workers AI periodically deprecates models; check the [catalog](https://developers.cloudflare.com/workers-ai/models/) and override the variable if one is retired. If the injection scanner model errors or returns no verdict, auto-draft is skipped (fail closed).

### Tests

```bash
npm test
```

## Prerequisites

- Cloudflare account with a domain
- [Email Routing](https://developers.cloudflare.com/email-routing/) enabled for receiving
- [Email Service](https://developers.cloudflare.com/email-service/) enabled for sending
- [Workers AI](https://developers.cloudflare.com/workers-ai/) enabled (for the agent)
- [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) configured for deployed/shared environments (required in production)

Any user who passes the shared Cloudflare Access policy can access all mailboxes in this app by design. This includes the MCP server at `/mcp` -- external AI tools (Claude Code, Cursor, etc.) connected via MCP can operate on any mailbox by passing a `mailboxId` parameter. There is no per-mailbox authorization; the Cloudflare Access policy is the single trust boundary.

## Architecture

```
┌──────────────┐     ┌──────────────────┐     ┌─────────────────┐
│   Browser    │────>│  Hono Worker     │────>│  MailboxDO      │
│  React SPA   │     │  (API + SSR)     │     │  (SQLite + R2)  │
│  Agent Panel │     │                  │     └─────────────────┘
└──────┬───────┘     │  /agents/* ──────┼────>┌─────────────────┐
       │             │                  │     │  EmailAgent DO  │
       │ WebSocket   │                  │     │  (AIChatAgent)  │
       └─────────────┤                  │     │  9 email tools  │
                     │                  │────>│  Workers AI     │
                     └──────────────────┘     └─────────────────┘
```

## License

Apache 2.0 -- see [LICENSE](LICENSE).

Originally created by Cloudflare, Inc. ([cloudflare/agentic-inbox](https://github.com/cloudflare/agentic-inbox)). This fork contains modifications and additions copyright (c) 2026 SonicStar Solutions Inc., released under the same license. See [NOTICE](NOTICE).
