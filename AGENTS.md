# AGENTS.md — Agentic Inbox backend (Cloudflare Worker)

## Project

Self-hosted email backend running on Cloudflare Workers: Hono API + React Router web client, per-mailbox Durable Objects with SQLite, R2 attachments, Cloudflare Email Routing for inbound/outbound mail, and an AI Email Agent/MCP server. A separate Kotlin Multiplatform mobile app (`cvbutani/agentic-inbox-mobile`) consumes this backend.

## Layout

- `workers/` — Worker entry (`app.ts`, `index.ts`), API routes (`workers/routes/`), Durable Objects (`workers/durableObject/`), AI agent and MCP (`workers/agent/`, `workers/mcp/`), shared helpers and schemas (`workers/lib/`), tests alongside code.
- `app/` — React Router web client (`app/routes/`).
- `shared/` — types and helpers shared between Worker and web app (features, folders, dates, import).
- `.github/workflows/` — CI (`.github/workflows/ci.yml`), Semgrep, and PR-Agent.
- `wrangler.jsonc` — bindings, vars/feature flags, Durable Object migrations, cron triggers.

## Commands

- `npm ci` — install dependencies
- `npm run typecheck` — generate Wrangler/React Router types and run `tsc -b`
- `npm test` — Vitest unit tests
- `npm run lint` — Biome lint over `app workers shared`
- `npm run build` — production bundle

CI requires typecheck, tests, and build to pass on PRs; run them before pushing.

## Architecture and invariants

- **Auth:** Cloudflare Access JWT validation lives in `workers/app.ts`; production fails closed when `POLICY_AUD` or `TEAM_DOMAIN` is missing. Local development skips Access. Do not add routes that bypass the shared Access boundary. AI agent and MCP routes are feature-gated via `workers/lib/features.ts` and advertised through `GET /api/v1/config` (`shared/features.ts`).
- **API:** Routes live under `/api/v1` in `workers/index.ts`. Validate request bodies with Zod schemas (`workers/lib/schemas.ts` and feature-specific schema modules), return structured JSON errors using `workers/lib/http.ts`, and never let bad input become a 500.
- **Durable Objects / SQLite:** Each mailbox is isolated in `MailboxDO` (`workers/durableObject/index.ts`). Add schema changes as migrations in `workers/durableObject/migrations.ts` (tracked in `d1_migrations`). Durable Object SQLite forbids SQL `BEGIN`/`COMMIT`; use `storage.transactionSync()` when atomicity is required. Migrations must be additive and preserve existing mailbox data; never rewrite or delete existing migrations.
- **Search/SQL:** Use parameterized queries. Durable Object SQLite rejects LIKE patterns over 50 bytes; use `workers/lib/search.ts` helpers (`splitLikeTerm`, `findOverlongSearchTerm`) rather than building unbounded `%term%` patterns.
- **R2 / attachments:** Attachment objects live under `attachments/:emailId/*`; deletion paths must clean up corresponding R2 objects and DO state.
- **Rate limits and idempotency:** Keep send rate limits (`workers/lib/rate-limit.ts`) and idempotency handling (`workers/lib/idempotency.ts`) intact; reuse them for new write endpoints.
- **Mobile compatibility:** `cvbutani/agentic-inbox-mobile` is a separate repo and older app versions remain in use. Keep API changes additive and optional-by-default: do not rename/remove fields, change response shapes, or tighten validation without a compatibility plan. Keep `/api/v1/config` feature discovery truthful — mobile expects to degrade gracefully when optional features are disabled or endpoints return 404/501.
- **Config/secrets:** Never commit real credentials. `DOMAINS`, `EMAIL_ADDRESSES`, `POLICY_AUD`, `TEAM_DOMAIN`, model overrides, and feature flags are deployment configuration (see `wrangler.jsonc` and `workers/types.ts`). Preserve defaults when env vars are unset.

## Testing and review expectations

- Add or update Vitest tests next to changed code: route tests under `workers/routes/*.test.ts`, Durable Object tests using `workers/durableObject/sqlite-harness.ts`.
- Keep PRs focused and link the issue/acceptance criteria in the PR description (see `.github/pull_request_template.md`). Update `README.md` when API or configuration behavior changes.
- Do not commit generated files (`worker-configuration.d.ts`, build output, `.tsbuildinfo`) or unrelated lockfile churn.
- When reviewing, prioritize correctness, security, and the invariants above. Do not report stylistic preferences that Biome already accepts.
