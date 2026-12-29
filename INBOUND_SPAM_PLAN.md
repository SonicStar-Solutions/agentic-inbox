# Plan: Inbound spam classification and spam endpoints (issue #26)

Classify inbound mail with Workers AI, file spam into the Spam folder, let users correct the
classification over the API and from the web client, and advertise the capability to other clients
(mobile) through `GET /api/v1/config`.

Based on reading `origin/main` at `3c24611` (not the stale `fix/label-emails-boolean` checkout) and
the reference implementation in the separate Worker repo, branch `feature/upstream-fixes`,
commit `9148cd7` (also in `UPSTREAM_PRS_INTEGRATION_PLAN.md` Phase 4).

> **Repo note:** issue #26 is the umbrella. `feature/spam-classification` (cut from `main`) carries
> the whole feature. Each phase below is a sub-issue of #26 with its own branch cut from the umbrella
> and a PR **into `feature/spam-classification`** — never directly into `main`. When every phase
> lands, one final PR merges `feature/spam-classification` → `main`. Nothing here has been built or
> run yet.

## What exists today (verified in code)

**Folders**

- `folders` seeds `('spam', 'Spam', 0)` in migration `1_initial_setup` (`workers/durableObject/migrations.ts`),
  so every mailbox already has a non-deletable Spam folder. `Folders.SPAM` and
  `FOLDER_DISPLAY_NAMES.spam = "Spam"` exist in `shared/folders.ts`.
- `SYSTEM_FOLDER_IDS` deliberately **excludes** Spam. `app/components/Sidebar.tsx` builds
  `customFolders = folders.filter(f => !SYSTEM_FOLDER_IDS.includes(f.id))`, so today Spam renders
  in the "Folders" section like a custom folder with rename/delete hover buttons — which fail
  server-side because `updateFolder`/`deleteFolder` reject `is_deletable = 0`. There is no Spam
  entry in `SYSTEM_FOLDER_LINKS`/`FOLDER_ICONS`, and no Spam entry in `FOLDER_EMPTY_STATES`
  (`app/routes/email-list.tsx`).
- Mail can already land in Spam via: mail rules / `blockedSenders` (`workers/lib/rules.ts`,
  `planInboundActions` → `moveEmail(id, "spam")`), IMAP import folder suggestions
  (`workers/lib/imap/folders.ts` maps Junk → `spam`), the Move-to-folder toolbar menu (folders list
  includes Spam), and bulk move (`BulkToolbar` targets include Spam). None of these set any spam flag.

**Database / Durable Object**

- Migrations on `main` end at **`13_snoozed_emails`** (merged with #44), not 12. The issue text
  ("migrations stop at `12_sender_name_and_reply_to`") predates that merge. The next migration must
  be **`14_add_is_spam`**; never edit 1–13.
- No `is_spam` column in `workers/db/schema.ts`, no `is_spam` anywhere in `workers/`, `app/` or
  `shared/` (grep confirms).
- `MailboxDO` (`workers/durableObject/index.ts`):
  - `createEmail(folder, email, attachments, options)` inserts explicit columns; `EmailData` has no
    `is_spam`. `upsertDraft` writes drafts (never spam).
  - Read paths: `getEmails` (Drizzle `select({...})` explicit columns), `getThreadedEmails` (two
    raw SQL `SELECT` lists — draft branch and non-draft branch), `searchEmails` (two raw `SELECT`
    lists — grouped and flat), `getEmailsByLabel` (raw `SELECT` list) all select explicit columns
    and must add `is_spam`. `getEmail` (`select()`) and `getThreadEmails` (`SELECT *`) already pick
    up new columns automatically.
  - All read paths normalize SQLite integers to booleans (`read: !!email.read`,
    `starred: !!email.starred`); `is_spam` should follow the same convention.
  - `moveEmail(id, folderId, options)` updates `folder_id` (and has special handling for the hidden
    `snoozed` folder: drops `snoozed_emails` row, sets `read = 0`, re-arms alarm). `bulkUpdate`'s
    `move` case runs one raw `UPDATE emails SET folder_id = ? WHERE ${where}`.
  - `#notify("emails")` powers WebSocket live updates; every mutating method calls it.
  - `workers/durableObject/sqlite-harness.ts` provides a real in-memory SQLite state via
    `node:sqlite` (`makeSqliteState()`), used with `new MailboxDO(state, {} as any)` in
    `workers/durableObject/snooze-listing.test.ts`. This is how migration/listing tests should be
    written.

**Inbound pipeline**

- `receiveEmail` in `workers/index.ts` (≈ lines 797–991): parses with PostalMime, resolves the
  mailbox (alias/envelope/header), reads mailbox settings, uploads attachments, resolves threading,
  then `stub.createEmail(Folders.INBOX, {...}, attachmentData)`. After storing it evaluates
  `planInboundActions(mailboxSettings, ...)` and applies rule actions; a rule that moves mail to
  Spam or Trash sets `hideFromAutomation = true` and the function returns before automation. Then it
  checks `isAutoDraftEnabled(mailboxSettings)` and `isAgentEnabled(env)` before triggering the agent
  via `getAgentByName(...).fetch(/onNewEmail)`.
- **There is no auto-reply in this repo yet** — issue #27 ("Port opt-in auto-reply") is still open
  and no `autoReply` code exists on `main`. #26 can only skip what exists (auto-draft), but the
  early return should sit before all automation triggers so #27 inherits it.

**AI helpers**

- `workers/lib/ai.ts` has `isPromptInjection(ai, bodyHtml, model)`, `verifyDraft(ai, body, model)`,
  and `rewriteDraft(ai, text, tone, model)`. No `classifySpam`.
- `workers/lib/models.ts`: `MODEL_DEFAULTS` (`agent`, `autoDraft`, `injectionScanner`,
  `draftVerifier`, `composeRewrite`), `MODEL_ENV_VARS` (`AI_MODEL_*`), `resolveModel(env, role)` and
  `extractAiText(result)` (handles `{ response }` and OpenAI-style `{ choices: [{ message: { content } }] }`).
- `injectionScanner` and `composeRewrite` default to `@cf/zai-org/glm-4.7-flash`.
  `workers/lib/models.test.ts` explicitly asserts **no default contains `llama-3.1-8b-instruct`**
  (on the #30 deprecation list). The Worker reference used `@cf/meta/llama-3.1-8b-instruct` for
  spam; that cannot be the default here.

**Feature flags / config**

- `shared/features.ts`: `AppFeatures { aiAgent: boolean; mcp: boolean }`.
- `workers/lib/features.ts`: `FeatureEnv` (`ENABLE_AI_AGENT`, `ENABLE_MCP`, `APP_VERSION`, `AI`,
  `EMAIL_AGENT`, `EMAIL_MCP`), `flagDisabled(value)` (true only for `false`, `"false"`, `"0"`
  trimmed/lowercased), `isAgentEnabled`, `isMcpEnabled`, `getAppFeatures`, `getAppVersion`.
- `GET /api/v1/config` (`workers/index.ts` ≈ line 148) returns `{ domains, emailAddresses, features,
  version }`. Web reads it via `queryKeys.config` (`app/components/AiRewriteMenu.tsx`, `app/routes/home.tsx`).
  Mobile (separate repo) treats unknown feature keys/missing fields as optional.

**Web client**

- `app/components/EmailPanel.tsx` owns the reading pane: fetches `useEmail`, thread replies, folders,
  mailbox; toolbar actions for star/read/move/snooze/unsubscribe/delete; closes panel on move/delete.
  `app/components/email-panel/EmailPanelToolbar.tsx` renders toolbar buttons (phosphor icons, Kumo
  `Button`/`Tooltip`); `EmailPanelHeader` shows subject; `SingleMessageView`/`ThreadMessage` render
  bodies.
- `app/components/Sidebar.tsx`: `SYSTEM_FOLDER_LINKS` + `FOLDER_ICONS` (Inbox, Sent, Drafts, Archive,
  Trash), custom folders with rename/delete hover controls, unread counts from `useFolders`.
- `app/types/index.ts` `Email` has no `is_spam`. `app/services/api.ts` has typed wrappers; a
  `SpamResult` response type will live beside them. `app/queries/emails.ts` mutations invalidate
  `["emails", mailboxId]` + folders via `useInvalidateEmailData()`; mutations whose caller shows its
  own error toast set `meta: { handlesOwnError: true }` (`MutationErrorToasts` skips them).
- `app/routes/email-list.tsx` has `FOLDER_EMPTY_STATES` keyed by folder id; no Spam entry (falls back
  to generic "No emails").
- `app/lib/*.test.ts` are the existing pure-logic web tests (node env); components have no DOM tests.

**Tests / CI conventions**

- Route tests use `app.request(path, init, env, fakeExecutionCtx().ctx)` with `makeFakeEnv` /
  `makeFakeMailboxStub` from `workers/test-utils.ts`. **`makeFakeEnv` currently sets `AI: {}`** (truthy
  for feature flags, no `.run`), and the fake stub has no `setEmailSpam`.
- `workers/lib/ai.test.ts` has a `fakeAi(impl)` helper; `workers/lib/features.test.ts` and
  `workers/routes/config.test.ts` assert exact `features` objects and will need the new key.
- `.github/workflows/ci.yml` and `semgrep.yml` only run on PRs whose **base is `main`/`develop`**, so
  phase PRs into `feature/spam-classification` will not get them automatically (PR-Agent runs on all
  PRs). See Rollout.

## Reference port (Worker `9148cd7`) and deliberate deviations

The Worker commit is the source for `SPAM_PROMPT`/`classifySpam()`, the `is_spam` column + index,
`setEmailSpam()`, the `POST .../emails/:id/spam` route, `spamClassification: Boolean(env.AI)` in
features, and the `receiveEmail` flow (classify before storing, skip automation when spam). We
deviate in these places, on purpose:

1. Migration is `14_add_is_spam` (13 is taken by `13_snoozed_emails` on `main`).
2. Default classifier model is `@cf/zai-org/glm-4.7-flash` with `AI_MODEL_SPAM_CLASSIFIER` override
   (repo forbids `llama-3.1-8b-instruct` defaults); prompt is unchanged.
3. `classifySpam` uses `extractAiText` (both response shapes) and fails open explicitly on missing
   verdict, blank output, or thrown error (reference silently defaulted to "NO").
4. `is_spam` is normalized to a **boolean** in every DO read path (like `read`/`starred`), not left
   as SQLite 0/1.
5. Feature flag is `ENABLE_SPAM_CLASSIFICATION` (default on, requires `AI`), reported as
   `features.spamClassification`, matching the existing `flagDisabled`/binding pattern rather than
   `Boolean(env.AI)` alone.
6. `setEmailSpam` returns `null` for an unknown email (route → 404), calls `#notify("emails")`, and
   clears a stale `snoozed_emails` row (like `moveEmail`), instead of silently updating 0 rows.
7. `is_spam` and folder Spam stay in sync for manual moves via `moveEmail` and bulk `move`, not only
   through `setEmailSpam`.
8. Auto-reply is not implemented here (#27); the inbound early return still gates all automation.
9. Web promotes Spam to a real system folder in the sidebar (reference had no web work) so the moved
   mail is reachable and the broken custom-folder controls disappear.

## Design decisions

- **D1 — `14_add_is_spam`, additive.** `ALTER TABLE emails ADD COLUMN is_spam INTEGER DEFAULT 0;`
  plus `CREATE INDEX IF NOT EXISTS idx_emails_is_spam ON emails(is_spam);`, wrapped in `txn()` like
  migration 12. Existing rows read 0 (not spam). Tested on a fresh DB and on an upgrade from
  migration 12 with pre-existing rows, both via the real SQLite harness.

- **D2 — `is_spam` is a boolean on every API/DO row.** SQLite stores 0/1; `getEmails`,
  `getThreadedEmails` (both branches), `getEmail`, `getThreadEmails`, `searchEmails`,
  `getEmailsByLabel` map `is_spam: !!row.is_spam`. Domain-wide "All inboxes" endpoints
  (`workers/routes/domain-inbox.ts`) pass DO rows through unchanged, so they inherit the field.
  `EmailMetadata`/`EmailFull` (`workers/lib/schemas.ts`) and `Email` (`app/types/index.ts`) gain
  `is_spam?: boolean`. Additive for older clients.

- **D3 — `is_spam` mirrors the Spam folder.**
  - Inbound AI flag → stored directly in Spam with `is_spam = 1`.
  - `setEmailSpam(id, true)` → `is_spam = 1, folder_id = 'spam'`; `setEmailSpam(id, false)` →
    `is_spam = 0, folder_id = 'inbox'` (issue acceptance: unmarking returns to Inbox).
  - `moveEmail` / bulk `move`: moving into Spam sets `is_spam = 1`; moving out of Spam sets
    `is_spam = 0`; other moves leave it alone. Because mail rules use `moveEmail(id, "spam")`, a
    rule/blocked-sender move also flags the message as spam. Snooze/unsnooze only change
    `folder_id`/`read`, so a snoozed spam message comes back to Spam still flagged.
  - `setEmailSpam` works on any existing email id (API-level; the web only offers it on received
    mail — not Sent/Drafts). Unknown id → 404.

- **D4 — Feature flag `ENABLE_SPAM_CLASSIFICATION`.** Add to `FeatureEnv` and
  `isSpamClassificationEnabled(env)`: disabled for `false`/`"false"`/`"0"`, otherwise enabled only
  when the `AI` binding exists. `AppFeatures` gains `spamClassification`; `getAppFeatures` reports it
  in `GET /api/v1/config` (truthful for mobile capability discovery). Independent of
  `ENABLE_AI_AGENT`/`ENABLE_MCP`. Automated classification is skipped when disabled; **manual spam
  marking and the Spam folder are not gated** (they need no AI).

- **D5 — Classifier `classifySpam(ai, { sender, subject, body }, model)` fails open.**
  Prompt ported verbatim from the Worker branch; plain text via `stripHtmlToText(body).slice(0, 1000)`;
  returns `false` without calling the model when there is neither subject nor text. `YES` → true,
  anything else → false. Missing/blank verdict or `ai.run` throwing logs via `console.error` and
  returns false — a broken classifier must never delay, lose, or misroute mail to Spam. Model
  default `MODEL_DEFAULTS.spamClassifier = "@cf/zai-org/glm-4.7-flash"`, env override
  `AI_MODEL_SPAM_CLASSIFIER`, resolved by callers with `resolveModel(env, "spamClassifier")` (like
  `rewriteDraft`). `receiveEmail` still wraps the call defensively.

- **D6 — Inbound order.** In `receiveEmail`, compute `emailBody` (`html || textToHtml(text) || ""`)
  and `senderEmail` right after reading mailbox settings (before uploading attachments), run
  `classifySpam` when `isSpamClassificationEnabled(env)`, then `createEmail(isSpam ? Folders.SPAM :
  Folders.INBOX, { ..., is_spam: isSpam ? 1 : 0 }, attachmentData)`. Mail rules still run afterwards
  (user rules win on folder; `moveEmail` keeps `is_spam` in sync). Then, before any automation:
  `if (isSpam || hideFromAutomation) { log; return; }` — skips auto-draft for flagged mail and for
  rule-moved spam/trash, and is the hook future auto-reply (#27) inherits. Fail-open classification
  lands in Inbox and auto-draft proceeds as before.

- **D7 — Endpoint contract.**
  `POST /api/v1/mailboxes/:mailboxId/emails/:id/spam`, body validated by Zod
  `SetSpamSchema = z.object({ spam: z.boolean() })`:
  - `200` → `{ "status": "marked_spam" | "marked_not_spam", "email_id": string, "is_spam": boolean, "folder_id": "spam" | "inbox" }`
  - `400` → invalid/missing body (`parseJsonBody`)
  - `404` → `{ "error": "Email not found" }`
  No idempotency key needed (state-setting POST, like snooze).

- **D8 — Web UX.**
  - `shared/folders.ts`: add `Folders.SPAM` to `SYSTEM_FOLDER_IDS` (and to the
    `FOLDER_TOOL_DESCRIPTION` / `MOVE_FOLDER_TOOL_DESCRIPTION` lists); `Sidebar.tsx` adds a Spam
    system link with a warning icon and unread count; Spam disappears from custom folders (and its
    broken rename/delete buttons).
  - Reading pane: when the open message is spam (`email.is_spam === true` or folder is Spam), show a
    banner ("This message was marked as spam." + **Not spam** button) below the subject header and
    offer **Not spam** in the toolbar; otherwise offer **Mark as spam**. Hidden on Sent and Drafts.
  - Clicking either calls the mutation, shows a success toast ("Marked as spam" / "Moved to Inbox"),
    closes the panel (the message left the current folder, same as move), and invalidates email lists
    + folder counts. Errors show an error toast and leave the panel open.
  - Manual controls do not depend on `features.spamClassification` (the web is served by the same
    Worker that provides the endpoint), but the `/config` flag is available for other clients.

## Phase 1 — Storage, migration and MailboxDO spam state

**Branch:** `feature/spam-classification-p1-storage-do` → PR into `feature/spam-classification`
**Depends on:** nothing. Lands first.

**Files**

- Modify `workers/db/schema.ts` — add `is_spam: integer("is_spam").default(0)` to `emails`.
- Modify `workers/durableObject/migrations.ts` — append migration `14_add_is_spam` (never touch 1–13):

  ```ts
  {
  	// Spam state for inbound classification and manual corrections (#26).
  	// Additive: existing rows default to 0 (not spam).
  	name: "14_add_is_spam",
  	sql: txn(`
  		ALTER TABLE emails ADD COLUMN is_spam INTEGER DEFAULT 0;
  		CREATE INDEX IF NOT EXISTS idx_emails_is_spam ON emails(is_spam);
  	`),
  },
  ```

- Modify `workers/durableObject/index.ts`:
  - `EmailData`: add `is_spam?: number;`.
  - `createEmail`: write `is_spam: email.is_spam ? 1 : 0` in `.values({...})`.
  - Read paths — add `is_spam` to explicit selects and normalize with `!!`:
    - `getEmails`: add `is_spam: schema.emails.is_spam` to the Drizzle select; map `is_spam: !!email.is_spam`.
    - `getThreadedEmails`: add `lp.is_spam` to the draft-folder SELECT list and `lif.is_spam` to the
      non-draft SELECT list; in both `rows.map(...)` returns add `is_spam: !!row.is_spam`.
    - `searchEmails`: add `e.is_spam` to both SELECT lists (grouped and flat); mapper adds `is_spam: !!row.is_spam`.
    - `getEmailsByLabel`: add `e.is_spam` to SELECT and `is_spam: !!email.is_spam` to the mapper.
    - `getEmail`: return `is_spam: !!email.is_spam`.
    - `getThreadEmails`: map `is_spam: !!email.is_spam`.
  - New method `setEmailSpam`:

    ```ts
    /**
     * Mark an email as spam (Spam folder, is_spam = 1) or not spam (Inbox, is_spam = 0).
     * Returns null when the email does not exist. Clears a stale snooze like moveEmail().
     */
    async setEmailSpam(emailId: string, spam: boolean, options: { silent?: boolean } = {}) {
    	const sql = this.ctx.storage.sql;
    	const row = [...sql.exec(`SELECT id, folder_id FROM emails WHERE id = ?`, emailId)][0] as
    		| { id: string; folder_id: string }
    		| undefined;
    	if (!row) return null;
    	const folderId = spam ? Folders.SPAM : Folders.INBOX;
    	sql.exec(`UPDATE emails SET is_spam = ?, folder_id = ? WHERE id = ?`, spam ? 1 : 0, folderId, emailId);
    	if (row.folder_id === SNOOZE_FOLDER) {
    		sql.exec(`DELETE FROM snoozed_emails WHERE email_id = ?`, emailId);
    		sql.exec(`UPDATE emails SET read = 0 WHERE id = ?`, emailId);
    		if (!options.silent) await this.#armAlarm();
    	}
    	if (!options.silent) this.#notify("emails");
    	return { email_id: emailId, is_spam: spam, folder_id: folderId };
    }
    ```

  - `moveEmail`: sync the flag in the Drizzle `.set(...)` — when `folderId === Folders.SPAM` set
    `is_spam: 1`; when the row was in Spam (`before?.folder_id === Folders.SPAM`) and the target is
    not Spam set `is_spam: 0`; otherwise leave it out of the update.
  - `bulkUpdate` `"move"` case: keep `folder_id != 'snoozed'` filtering from `buildBulkWhere`, and
    sync spam in the same statement:

    ```ts
    sql.exec(
    	`UPDATE emails SET folder_id = ?, is_spam = CASE WHEN ? = 'spam' THEN 1 WHEN folder_id = 'spam' THEN 0 ELSE is_spam END WHERE ${where}`,
    	folder.id,
    	folder.id,
    	...params,
    );
    ```

- Modify `workers/lib/schemas.ts` — `EmailMetadata` gains `is_spam?: boolean;`.
- Modify `app/types/index.ts` — `Email` gains `is_spam?: boolean;` (harmless type addition, keeps web typed).
- Modify tests whose expectations change:
  - `workers/durableObject/index.test.ts` first test (`getEmailsByLabel` booleans): mocked rows lack
    `is_spam`, so the expected objects gain `is_spam: false`.
  - `workers/durableObject/snooze.test.ts` "bulk move excludes snoozed emails...": update the
    expected UPDATE params to `["archive", "archive", "e1", "e2"]` (folder id bound twice) — query
    still filtered by `buildBulkWhere`.
- Create `workers/durableObject/spam.test.ts` using `makeSqliteState()` + `new MailboxDO(state, {} as any)`
  (mock `cloudflare:workers` like `snooze-listing.test.ts`).

**Tests (Phase 1)**

1. Fresh DB: all migrations apply; `PRAGMA table_info(emails)` includes `is_spam` with default `0`;
   `sqlite_master` has `idx_emails_is_spam`; applying `applyMigrations` again is a no-op.
2. Upgrade: `applyMigrations(sql, mailboxMigrations.slice(0, 12), storage)` → insert an email row with
   the pre-14 column list → construct `MailboxDO` (applies 13 and 14) → row still exists with
   `is_spam = 0`; new rows default 0.
3. `createEmail` with `is_spam: 1` stores in Spam and reads back `is_spam: true` through `getEmail`,
   `getEmails`, `getThreadedEmails` (inbox + draft branches), `getThreadEmails`, `searchEmails`
   (flat + `group_by_thread`), `getEmailsByLabel`.
4. `setEmailSpam(id, true)` → folder `spam`, `is_spam = 1`, returns `{ email_id, is_spam: true,
   folder_id: "spam" }`; `setEmailSpam(id, false)` → folder `inbox`, `is_spam = 0`; unknown id → `null`.
5. `setEmailSpam` on a snoozed row removes the `snoozed_emails` row and restores `read = 0` so the
   alarm cannot move it back later.
6. `moveEmail(id, "spam")` sets `is_spam = 1`; `moveEmail` from Spam to Archive/Inbox clears it;
   moving between non-spam folders preserves the flag. Same three cases for `bulkUpdate` `move`.
7. `snoozeEmail`/`unsnoozeEmail` on a spam row keeps `is_spam = 1` and restores it to Spam.

**Acceptance**

- Migration is additive (1–13 untouched), tested on fresh DB and on upgrade with existing rows.
- Spam state round-trips; `is_spam` is a boolean in every DO list/detail/thread/search/label row.
- `npm run typecheck`, `npm test`, `npm run build`, `npm run lint` pass.

## Phase 2 — Spam classifier, model config and feature flag

**Branch:** `feature/spam-classification-p2-classifier-flags` → PR into `feature/spam-classification`
**Depends on:** Phase 1 (for the branch order; no code dependency — can be reviewed in parallel).

**Files**

- Modify `workers/lib/models.ts`:
  - `MODEL_DEFAULTS.spamClassifier: "@cf/zai-org/glm-4.7-flash"` (doc comment: inbound spam
    classifier, fails open on error).
  - `MODEL_ENV_VARS.spamClassifier: "AI_MODEL_SPAM_CLASSIFIER"`.
- Modify `workers/lib/ai.ts` — add the Spam Classifier section (update the file header list too):

  ```ts
  // ── Spam Classifier ────────────────────────────────────────────────

  const SPAM_PROMPT = `You are an email spam filter.
  Analyze the following email (sender, subject, and content). Is this email unsolicited bulk commercial email, phishing, a scam, or abusive spam?

  Return ONLY "YES" if it is spam.
  Return ONLY "NO" if it is a legitimate email (newsletters user might have subscribed to, receipts, personal or business correspondence).

  Respond with exactly one word: YES or NO.`;

  /**
   * Classify an inbound email as spam. Fails open (returns false) on model errors
   * or unusable output so a broken classifier never blocks or misroutes mail.
   */
  export async function classifySpam(
  	ai: Ai,
  	email: { sender: string; subject: string; body: string },
  	model: string = MODEL_DEFAULTS.spamClassifier,
  ): Promise<boolean> {
  	const plainText = stripHtmlToText(email.body).trim().slice(0, 1000);
  	if (!plainText && !email.subject) return false;
  	const input = `From: ${email.sender}\nSubject: ${email.subject}\n\n${plainText}`;
  	try {
  		const response = (await ai.run(
  			// @ts-expect-error — model is configurable, so not in the generated union
  			model,
  			{
  				messages: [
  					{ role: "system", content: SPAM_PROMPT },
  					{ role: "user", content: input },
  				],
  				max_tokens: 10,
  				temperature: 0,
  			},
  		)) as unknown;
  		const text = extractAiText(response);
  		if (text === null || !text.trim()) {
  			console.error("Spam classification failed: model returned no verdict; delivering to Inbox");
  			return false;
  		}
  		return text.trim().toUpperCase().includes("YES");
  	} catch (e) {
  		console.error("Spam classification failed:", (e as Error).message);
  		return false;
  	}
  }
  ```

- Modify `shared/features.ts`: `AppFeatures` gains `spamClassification: boolean;`.
- Modify `workers/lib/features.ts`:

  ```ts
  export interface FeatureEnv {
  	ENABLE_AI_AGENT?: string | boolean;
  	ENABLE_MCP?: string | boolean;
  	ENABLE_SPAM_CLASSIFICATION?: string | boolean;
  	APP_VERSION?: string;
  	AI?: unknown;
  	EMAIL_AGENT?: unknown;
  	EMAIL_MCP?: unknown;
  }

  /** Automated inbound spam classification (needs the AI binding and its flag). */
  export function isSpamClassificationEnabled(env: FeatureEnv): boolean {
  	if (flagDisabled(env.ENABLE_SPAM_CLASSIFICATION)) return false;
  	return Boolean(env.AI);
  }

  export function getAppFeatures(env: FeatureEnv): AppFeatures {
  	return {
  		aiAgent: isAgentEnabled(env),
  		mcp: isMcpEnabled(env),
  		spamClassification: isSpamClassificationEnabled(env),
  	};
  }
  ```

- Docs/config (same PR so the flag/docs stay in sync):
  - `README.md`: config JSON example gains `"spamClassification": true`; feature-flag list gains
    `ENABLE_SPAM_CLASSIFICATION` (default on, `false`/`0` disables automated inbound classification
    and reports it off without the `AI` binding; manual spam controls still work); AI models table
    gains `Spam classifier | AI_MODEL_SPAM_CLASSIFIER | @cf/zai-org/glm-4.7-flash`.
  - `.dev.vars.example`: add commented `# ENABLE_SPAM_CLASSIFICATION=false` with the flag comment.
  - `wrangler.jsonc`: add commented `// "AI_MODEL_SPAM_CLASSIFIER": "@cf/zai-org/glm-4.7-flash"` in
    the model-overrides list and mention `ENABLE_SPAM_CLASSIFICATION` in the vars comment.
- Tests:
  - `workers/lib/ai.test.ts` (extend with `classifySpam` import + describe):
    - default model is `MODEL_DEFAULTS.spamClassifier` and does not contain `llama-3.1-8b-instruct`;
    - explicit model override wins;
    - `{ response: "YES" }` / `{ response: "no" }` and `{ choices: [{ message: { content: "YES" } }] }` map to true/false;
    - missing `{}` / blank `{ response: "  " }` → `false` and logs (`console.error` already spied);
    - thrown model error → `false` and logs;
    - body HTML is stripped and truncated to 1000 chars in the user message; sender + subject included;
    - empty body and empty subject skips the model (`ai.run` not called) → `false`.
  - `workers/lib/features.test.ts`: update the default expectation to
    `{ aiAgent: true, mcp: true, spamClassification: true }`; add flag-off cases
    (`false`, `"false"`, `"FALSE"`, `"0"`), missing-`AI` case → false, independence from
    `ENABLE_AI_AGENT`/`ENABLE_MCP`.
  - `workers/routes/config.test.ts`: default features object includes `spamClassification: true`;
    disabled via `ENABLE_SPAM_CLASSIFICATION="false"`; disabled when `env.AI = undefined`; update the
    two existing disabled expectations accordingly.
  - `workers/lib/models.test.ts`: existing deprecation loop automatically covers the new default;
    add `spamClassifier` to the override assertion (e.g. `AI_MODEL_SPAM_CLASSIFIER`).

**Acceptance**

- `classifySpam` fails open on every failure mode and uses the configurable model.
- `GET /api/v1/config` reports `features.spamClassification` truthfully and README/config docs list
  the flag and model override.
- `npm run typecheck`, `npm test`, `npm run build`, `npm run lint` pass.

## Phase 3 — Inbound classification pipeline and spam endpoint

**Branch:** `feature/spam-classification-p3-inbound-endpoint` → PR into `feature/spam-classification`
**Depends on:** Phase 1 (`setEmailSpam`, `is_spam` column/createEmail) and Phase 2 (`classifySpam`,
`isSpamClassificationEnabled`, model).

**Files**

- Modify `workers/lib/schemas.ts`:

  ```ts
  /** POST /api/v1/mailboxes/:mailboxId/emails/:id/spam */
  export const SetSpamSchema = z.object({ spam: z.boolean() });
  ```

- Modify `workers/index.ts`:
  - Imports: add `SetSpamSchema` to the schemas import; `import { classifySpam } from "./lib/ai";`
    (alongside `rewriteDraft`); add `isSpamClassificationEnabled` to the `./lib/features` import.
  - Add route next to the move/snooze routes:

    ```ts
    app.post("/api/v1/mailboxes/:mailboxId/emails/:id/spam", async (c: AppContext) => {
    	const parsed = await parseJsonBody(c, SetSpamSchema);
    	if (!parsed.ok) return parsed.response;
    	const { spam } = parsed.data;
    	const result = await (c.var.mailboxStub as any).setEmailSpam(c.req.param("id")!, spam);
    	if (!result) return c.json({ error: "Email not found" }, 404);
    	return c.json({ status: spam ? "marked_spam" : "marked_not_spam", ...result });
    });
    ```

  - `receiveEmail`:
    - Right after `const mailboxSettings = await readMailboxSettings(env.BUCKET, mailboxId);` compute
      the values currently derived later:

      ```ts
      const emailBody = parsedEmail.html || (parsedEmail.text ? textToHtml(parsedEmail.text) : "");
      const senderEmail = (parsedEmail.from?.address || "").toLowerCase();

      let isSpam = false;
      if (isSpamClassificationEnabled(env)) {
      	try {
      		isSpam = await classifySpam(
      			env.AI,
      			{ sender: senderEmail, subject: parsedEmail.subject || "", body: emailBody },
      			resolveModel(env, "spamClassifier"),
      		);
      	} catch (e) {
      		console.error("Spam classification failed:", (e as Error).message);
      		isSpam = false;
      	}
      }
      const targetFolder = isSpam ? Folders.SPAM : Folders.INBOX;
      ```

      (The try/catch is belt-and-braces; `classifySpam` already fails open.)
    - `stub.createEmail(targetFolder, { ... sender: senderEmail, body: emailBody, ..., is_spam: isSpam ? 1 : 0 }, attachmentData)`.
      Remove the now-duplicate `const senderEmail = ...` line in the rules block.
    - Replace the `hideFromAutomation` early return with:

      ```ts
      if (isSpam || hideFromAutomation) {
      	console.log(
      		isSpam
      			? `Message ${messageId} classified as spam for ${mailboxId}; skipping automation.`
      			: `Mail rule moved ${messageId} to Spam/Trash for ${mailboxId}; skipping automation.`,
      	);
      	return;
      }
      ```

      followed by the existing `isAutoDraftEnabled` and `isAgentEnabled` checks and agent trigger.
      (No auto-reply code — #27 is still open; placing this return before all triggers means #27
      inherits it.)
- Modify `workers/test-utils.ts`:
  - `makeFakeEnv`: default `AI` becomes a working fake
    `{ run: async () => ({ response: "NO" }) }` (still truthy for feature flags; existing inbound
    tests would otherwise hit a missing `.run` and log classifier errors).
  - `makeFakeMailboxStub`: add `setEmailSpam`:

    ```ts
    async setEmailSpam(emailId: string, spam: boolean) {
    	const row = rows.find((r) => r.email.id === emailId);
    	if (!row) return null;
    	const folderId = spam ? "spam" : "inbox";
    	row.folder = folderId;
    	row.email.is_spam = spam;
    	return { email_id: emailId, is_spam: spam, folder_id: folderId };
    },
    ```

- Create `workers/inbound-spam.test.ts` (route/inbound behavior with `makeFakeEnv` + `receiveEmail`):
  1. **Flagged**: `env.AI = { run: vi.fn(async () => ({ response: "YES" })) }`; deliver mail →
     `ai.run` called once with `MODEL_DEFAULTS.spamClassifier` (or `AI_MODEL_SPAM_CLASSIFIER` when
     set), system prompt contains "spam filter", user message has From/Subject/body; stored row has
     folder `spam`, `email.is_spam === 1`; `agentCalls` is empty; `console.log` mentions skipping automation.
  2. **Unflagged**: default fake AI `"NO"` → folder `inbox`, `is_spam === 0`, agent trigger called.
  3. **Failed classification**: `ai.run` rejects → folder `inbox`, `is_spam === 0`,
     `console.error` called with "Spam classification failed", agent trigger still called (fail open).
     Also `{ response: "" }` → Inbox + log.
  4. **Flag off**: `env.ENABLE_SPAM_CLASSIFICATION = "false"` → `ai.run` not called, Inbox,
     `is_spam === 0`, agent called. **No AI binding**: `env.AI = undefined` → no crash, no model
     call, Inbox, agent called.
  5. **Flagged + rule**: AI says YES and a rule moves mail to Archive → `moveEmail` called, row ends in
     Archive, `email.is_spam` cleared by the move sync (Phase 1 behavior), no agent call.
  6. **Auto-draft disabled + spam**: stays skipped (existing behavior unchanged).
- Create `workers/routes/spam.test.ts`:
  1. `POST /emails/e1/spam { spam: true }` → 200
     `{ status: "marked_spam", email_id: "e1", is_spam: true, folder_id: "spam" }`; stub row folder
     `spam`, `email.is_spam === true`.
  2. `{ spam: false }` on the spam row → 200
     `{ status: "marked_not_spam", email_id: "e1", is_spam: false, folder_id: "inbox" }`; row folder
     `inbox`, `is_spam === false`.
  3. Invalid bodies (`{}`, `{ spam: "yes" }`, `{ spam: 1 }`, non-JSON) → 400; stub not called.
  4. Unknown id → 404 `{ error: "Email not found" }`.
  5. Manual endpoint works with `ENABLE_SPAM_CLASSIFICATION="false"` and `env.AI = undefined`
     (no AI involved).
  6. `GET /emails/e1` returns the stub's `is_spam` boolean in the response (propagation through
     detail route; list/thread propagation is covered in Phase 1 DO tests).
- Modify `README.md`: add a short "Spam classification" section describing the flag, Spam routing,
  fail-open behavior, filter/move sync, and the manual endpoint
  (`POST /api/v1/mailboxes/:mailboxId/emails/:id/spam` with `{ "spam": true|false }`).

**Acceptance**

- Tests cover flagged / unflagged / failed / disabled classification and the endpoint
  (success, bad body, unknown id, works without AI).
- Flagged mail is stored in Spam with `is_spam = 1` and never triggers auto-draft; failed
  classification delivers to Inbox and logs.
- `npm run typecheck`, `npm test`, `npm run build`, `npm run lint` pass.

## Phase 4 — Web client: Spam folder, Mark as spam / Not spam action and banner

**Branch:** `feature/spam-classification-p4-web-ui` → PR into `feature/spam-classification`
**Depends on:** Phase 3 (endpoint + response shape, `is_spam` in API responses).

**Files**

- Modify `shared/folders.ts`:
  - Add `Folders.SPAM` to `SYSTEM_FOLDER_IDS` between `Folders.ARCHIVE` and `Folders.TRASH`; update
    the comment (no longer "excludes spam").
  - `FOLDER_TOOL_DESCRIPTION = "Folder to list: inbox, sent, draft, archive, spam, trash"` and
    `MOVE_FOLDER_TOOL_DESCRIPTION = "Target folder: inbox, sent, draft, archive, spam, trash"`
    (used by agent + MCP tool descriptions; additive).
- Modify `app/components/Sidebar.tsx`:
  - Import `WarningIcon` from `@phosphor-icons/react`; add `[Folders.SPAM]: <WarningIcon size={18}
    weight="regular" />` to `FOLDER_ICONS`.
  - Add `{ id: Folders.SPAM, label: "Spam" }` to `SYSTEM_FOLDER_LINKS` between Archive and Trash
    (unread badge comes from `getUnreadCount(Folders.SPAM)`; spam disappears from `customFolders`
    because `SYSTEM_FOLDER_IDS` now includes it).
- Modify `app/routes/email-list.tsx`:
  - Import `WarningIcon`; add to `FOLDER_EMPTY_STATES`:

    ```tsx
    [Folders.SPAM]: {
    	icon: <WarningIcon size={48} weight="thin" className="text-kumo-subtle" />,
    	title: "No spam",
    	description: "Messages marked as spam will appear here.",
    },
    ```
- Modify `app/types/index.ts`: add `is_spam?: boolean;` to `Email` (if not already added in Phase 1;
  keep it here too so the web type lands with the UI).
- Modify `app/services/api.ts`:

  ```ts
  export interface SpamResult {
  	status: "marked_spam" | "marked_not_spam";
  	email_id: string;
  	is_spam: boolean;
  	folder_id: string;
  }
  // in api object, next to moveEmail:
  setEmailSpam: (mailboxId: string, id: string, spam: boolean) =>
  	post<SpamResult>(`/api/v1/mailboxes/${mailboxId}/emails/${id}/spam`, { spam }),
  ```
- Modify `app/queries/emails.ts`:

  ```ts
  export function useSetEmailSpam() {
  	const invalidate = useInvalidateEmailData();
  	return useMutation({
  		meta: { handlesOwnError: true }, // EmailPanel shows its own toast
  		mutationFn: ({ mailboxId, id, spam }: { mailboxId: string; id: string; spam: boolean }) =>
  			api.setEmailSpam(mailboxId, id, spam),
  		onSuccess: (_data, { mailboxId }) => invalidate(mailboxId),
  	});
  }
  ```
- Create `app/lib/spam.ts` (pure helpers, testable in node):

  ```ts
  import { Folders } from "shared/folders";
  import type { Email } from "~/types";

  /** True when a message is spam: flagged by the classifier/user or sitting in Spam. */
  export function isSpamEmail(email: Pick<Email, "is_spam" | "folder_id">, folder?: string): boolean {
  	return email.is_spam === true || (email.folder_id ?? folder) === Folders.SPAM;
  }

  /** Spam toggle is offered on received mail only: never Sent, Drafts, or hidden snoozed mail. */
  export function canToggleSpam(email: Pick<Email, "folder_id">, folder?: string): boolean {
  	const current = email.folder_id ?? folder;
  	return current !== Folders.SENT && current !== Folders.DRAFT && current !== "snoozed";
  }

  export function spamActionLabel(spam: boolean): "Not spam" | "Mark as spam" {
  	return spam ? "Not spam" : "Mark as spam";
  }
  ```
- Create `app/components/email-panel/SpamBanner.tsx`:

  ```tsx
  import { Button } from "@cloudflare/kumo";
  import { WarningIcon } from "@phosphor-icons/react";

  export default function SpamBanner({ onNotSpam }: { onNotSpam: () => void }) {
  	return (
  		<div
  			role="status"
  			className="flex items-center gap-3 border-b border-kumo-line bg-kumo-warning-muted px-4 py-2.5 text-sm text-kumo-default shrink-0 md:px-6"
  		>
  			<WarningIcon size={18} className="shrink-0 text-kumo-warning" />
  			<span className="flex-1">This message was marked as spam.</span>
  			<Button variant="secondary" size="sm" onClick={onNotSpam}>
  				Not spam
  			</Button>
  		</div>
  	);
  }
  ```

  (`bg-kumo-warning-muted` is already used in `app/routes/search-results.tsx`.)
- Modify `app/components/EmailPanel.tsx`:
  - Import `useSetEmailSpam`, `SpamBanner`, `{ canToggleSpam, isSpamEmail, spamActionLabel }`.
  - After the `if (!email) return <EmailPanelSkeleton />;` guard:

    ```tsx
    const spam = isSpamEmail(email, folder);
    const showSpamAction = canToggleSpam(email, folder);
    const handleToggleSpam = async () => {
    	if (!mailboxId) return;
    	try {
    		await setEmailSpam.mutateAsync({ mailboxId, id: email.id, spam: !spam });
    		toastManager.add({ title: spam ? "Moved to Inbox" : "Marked as spam" });
    		closePanel();
    	} catch (err) {
    		toastManager.add({
    			title: err instanceof Error && err.message ? err.message : "Could not update spam.",
    			variant: "error",
    		});
    	}
    };
    ```

  - Pass `isSpam={spam}` and `onToggleSpam={showSpamAction ? handleToggleSpam : undefined}` to
    `EmailPanelToolbar`.
  - Render `{spam && <SpamBanner onNotSpam={handleToggleSpam} />}` between `EmailPanelHeader` and
    the scroll container.
- Modify `app/components/email-panel/EmailPanelToolbar.tsx`:
  - Props: `isSpam?: boolean; onToggleSpam?: () => void;`.
  - After `<SnoozeMenu>` render:

    ```tsx
    {onToggleSpam && (
    	<Tooltip content={spamActionLabel(Boolean(isSpam))} side="bottom" asChild>
    		<Button
    			variant="ghost"
    			shape="square"
    			size="sm"
    			icon={<WarningIcon size={18} />}
    			onClick={onToggleSpam}
    			aria-label={spamActionLabel(Boolean(isSpam))}
    		/>
    	</Tooltip>
    )}
    ```

    (import `WarningIcon` + `spamActionLabel`).
- Tests:
  - Create `app/lib/spam.test.ts`: `isSpamEmail` true for `is_spam: true`, true for folder/id `spam`
    when `is_spam` missing/false, false for inbox; `canToggleSpam` false for sent/draft/snoozed, true
    for inbox/spam/archive/custom; `spamActionLabel` mapping.
  - Create `shared/folders.test.ts`: `SYSTEM_FOLDER_IDS` includes `Folders.SPAM` and does not list
    it after `TRASH`; `FOLDER_DISPLAY_NAMES[Folders.SPAM] === "Spam"`.
- Manual verification (record in PR):
  - Sidebar shows **Spam** as a system link with unread count and no rename/delete hover buttons;
    Spam folder renders its list and the "No spam" empty state.
  - Opening an inbox message shows **Mark as spam**; clicking moves it to Spam (row gone from Inbox,
    unread badge on Spam updates), toast, panel closes.
  - Opening it from Spam shows the banner and **Not spam**; clicking returns it to Inbox, toast,
    panel closes.
  - Sent and Drafts messages do not show the spam control.
  - Existing Move-to-folder → Spam / bulk move to Spam still works and shows the spam state on reopen.

**Acceptance**

- "Mark as spam" / "Not spam" action and spam banner are wired to the endpoint and covered by pure
  helper tests; Spam is a first-class system folder in the sidebar.
- `npm run typecheck`, `npm test`, `npm run build`, `npm run lint` pass.

## Test matrix (issue #26 acceptance criteria → coverage)

| Requirement | Where |
| --- | --- |
| Migration additive, tested on a fresh DB | Phase 1 `workers/durableObject/spam.test.ts` (fresh + upgrade from 12) |
| `is_spam` propagated in list/detail responses | Phase 1 DO tests across all read paths; Phase 3 detail route test |
| Marking as spam moves to Spam; unmarking returns to Inbox | Phase 1 DO `setEmailSpam` + move/bulk sync tests; Phase 3 `workers/routes/spam.test.ts` |
| Flagged / unflagged / failed classification + endpoint | Phase 2 `ai.test.ts`; Phase 3 `inbound-spam.test.ts`, `spam.test.ts` |
| Classifier errors fail open and log | Phase 2 `ai.test.ts`; Phase 3 `inbound-spam.test.ts` |
| Feature flag reported in `/api/v1/config` | Phase 2 `features.test.ts`, `routes/config.test.ts` |
| Web Mark as spam / Not spam + banner | Phase 4 `app/lib/spam.test.ts` + manual checklist |

## Rollout / branch structure

Issue #26 is the umbrella: `feature/spam-classification` (cut from `main`, carries this plan) holds
the whole feature. Each phase is a sub-issue of #26 with its own branch and a PR **into
`feature/spam-classification`** — never directly into `main`. When every phase lands, one final PR
merges `feature/spam-classification` → `main` and closes #26.

| Phase | Branch | PR target | Depends on |
|---|---|---|---|
| 1 — Storage, migration, MailboxDO spam state | `feature/spam-classification-p1-storage-do` | `feature/spam-classification` | — |
| 2 — Spam classifier, model config, feature flag | `feature/spam-classification-p2-classifier-flags` | `feature/spam-classification` | — (order after 1) |
| 3 — Inbound classification + spam endpoint | `feature/spam-classification-p3-inbound-endpoint` | `feature/spam-classification` | 1, 2 |
| 4 — Web Spam folder, action, banner | `feature/spam-classification-p4-web-ui` | `feature/spam-classification` | 3 |

Land phases 1 → 2 → 3 → 4 in order; cut each phase branch from the current
`feature/spam-classification` tip when work starts (or rebase on it if earlier phases landed).

**CI note:** `.github/workflows/ci.yml` and `.github/workflows/semgrep.yml` only trigger for PRs
targeting `main`/`develop`, so phase PRs into the feature branch get PR-Agent but not CI automatically.
Either add `feature/spam-classification` to `pull_request.branches` in both workflows (small commit on
the feature branch before opening Phase 1), or run `npm run typecheck && npm test && npm run build &&
npm run lint` locally on every phase PR and paste the results in the PR template.

## Risks and notes

- **Thread across folders**: a reply classified as spam while its thread lives in Inbox appears in
  Spam, and `getThreadEmails` still returns the whole thread regardless of folder. Accepted; users can
  correct with "Not spam".
- **Inbound latency / availability**: classification is awaited before storing, so inbound delivery
  waits on one Workers AI call. Fail-open + timeouts from the binding keep a broken model from losing
  mail; operators can set `ENABLE_SPAM_CLASSIFICATION=false`.
- **Model deprecation**: default model lives in `MODEL_DEFAULTS`, covered by `models.test.ts`; override
  with `AI_MODEL_SPAM_CLASSIFIER`.
- **Existing test expectations**: Phase 1 updates `durableObject/index.test.ts` (new boolean field)
  and `durableObject/snooze.test.ts` (bulk move SQL params); Phase 2 updates `features.test.ts` and
  `routes/config.test.ts`; Phase 3 changes `test-utils.ts` default `AI` to a callable fake.
- **Rules precedence**: user mail rules still run on AI-flagged mail; a rule move wins on folder and
  `moveEmail` clears `is_spam` when leaving Spam, but automation is still skipped for that inbound
  message.
- **Older clients / mobile**: new field and feature key are additive; older clients ignore them.
  Manual endpoint is independent of the AI flag; mobile should gate spam UI on
  `features.spamClassification` or endpoint availability.
