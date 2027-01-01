# Plan: All Inboxes view for the web client (issue #36)

One merged inbox per domain in the React web client, on top of the domain-wide API the Worker
already serves. Based on reading this repo's `main`-line code and `Mobile/docs/ALL_INBOXES_PLAN.md`
(the shipped mobile implementation). Nothing here has been built or run yet.

Repo note: the backend `feature/all-inboxes` branch is already merged into `main`. The web work
lives on `feature/all-inboxes-web` — the umbrella branch for issue #36. Each phase below is a
sub-issue of #36 with its own branch cut from the umbrella and a PR back into it; see
*Rollout / branch structure*.

## What exists today (verified in code)

**Backend — done, no changes needed.**

- `workers/routes/domain-inbox.ts` + `workers/lib/domain-inbox.ts` (with tests) serve:
  - `GET /api/v1/domains/:domain/emails?folder&threaded&limit&cursor` →
    `{ emails: [...summary + mailboxId + labels], totalCount, nextCursor }`
  - `GET /api/v1/domains/:domain/search?query&from&to&subject&date_start&date_end&is_read&is_starred&has_attachment&group&limit&cursor` → same shape
  - `GET /api/v1/domains/:domain/folders` → system folders only, unread summed across the
    domain's mailboxes, in `SYSTEM_FOLDER_IDS` order
- Pagination is a **keyset cursor** (`nextCursor`, base64 `(date, id)`), forward-only. `limit`
  defaults to 25, caps at 100. Rows carry `mailboxId`; all mutations stay on per-mailbox routes.
- **A mailbox's id IS its email address** (`workers/lib/email-helpers.ts` `listMailboxes` reads R2
  keys `mailboxes/{email}.json`), so the domain of any mailboxId is `domainOf(mailboxId)` — the
  helper already exists in `app/lib/mailbox-groups.ts`.

**Web client — nothing domain-scoped exists.** Everything keys off the route param `mailboxId`:

- `app/routes.ts`: only `/mailbox/:mailboxId/*`.
- `app/routes/email-list.tsx`: offset pagination (`page`/`limit` + Kumo `Pagination`), 30 s
  polling, selection/bulk via `app/lib/bulk.ts`, row shortcuts (j/k/x/e/#/s/u) inline.
- `app/routes/search-results.tsx`: page-based search with folder badge on rows.
- `app/components/Sidebar.tsx`: system folders, custom-folder CRUD, labels, scheduled, import.
- `app/components/Header.tsx`: search box navigates to `/mailbox/:id/search?q=`; settings gear;
  agent toggle.
- `app/routes/mailbox.tsx`: layout — sidebar, header, AirmailBand, agent panel,
  `useLiveUpdates(mailboxId)` (one WebSocket per mailbox, debounced invalidation via
  `app/lib/live.ts` `keysForScope`).
- `app/hooks/useUIStore.ts`: `selectedEmailId: string | null` — **no mailbox with the selection**.
  `EmailPanel` and `ComposePanel` get their mailbox from `useParams`, so a domain-scoped reading
  pane cannot fetch the right email today.
- Mutations (`app/queries/emails.ts`) all take an explicit `mailboxId` argument and invalidate
  `["emails", mailboxId]` + `["folders", mailboxId]` via `useInvalidateEmailData`.

**Mobile parity (`Mobile/docs/ALL_INBOXES_PLAN.md` "Implementation notes"):** entry only for
domains with 2+ mailboxes; every action routed by the row's `mailboxId`; bulk split into one
request per mailbox; drawer = system folders only; labels, custom folders, scheduled, settings
and agent hidden in scope; reply/forward locked to the owning mailbox; new-compose From = sheet
listing the domain's mailboxes, defaulting to the last used per domain; live updates = one socket
per mailbox, capped ~8; same thread in two mailboxes = two rows (v1).

## Design decisions

- **D1 — New route subtree, shared components (not dual-mode screens).**
  Add `/domain/:domain/*` routes (`routes/domain.tsx`, `domain-index.tsx`, `domain-email-list.tsx`,
  `domain-search.tsx`). "Reuse the email list and search screens" happens at the component level:
  `EmailRow`, `BulkToolbar`, `DayHeader`, `MailboxSplitView`, empty states and skeletons are shared.
  Rationale: the pagination model differs fundamentally (forward-only cursor vs numbered pages),
  label routes don't exist in domain scope, and the existing screens stay untouched (low regression
  risk). The visible result is the same list screen because the same components render it.
- **D2 — Cursor pagination UI = "Load more" via `useInfiniteQuery`.** Kumo `Pagination` needs
  page numbers; a keyset cursor cannot jump to page N without fetching every page before it.
  A "Load more" button (plus auto-fetch when a sentinel scrolls into view) is the standard
  merged-inbox pattern. Polling: `refetchInterval` on an infinite query refetches **all** loaded
  pages, so poll only while a single page is loaded —
  `refetchInterval: (q) => (q.state.data?.pages.length ?? 0) > 1 ? false : 30_000` — and let
  sockets/manual refresh cover the rest.
- **D3 — The selection carries its mailbox.** `useUIStore` gains `selectedMailboxId: string | null`;
  `selectEmail(id, mailboxId?)` sets both, `closePanel` clears both. Per-mailbox list hooks stamp
  every row with `mailboxId` (filled from the request, like mobile Phase 2), so both scopes call
  `selectEmail(email.id, email.mailboxId)` uniformly. `EmailPanel` / `ComposePanel` use
  `selectedMailboxId ?? useParams().mailboxId`. Fully backwards compatible.
- **D4 — Row mutations route to the row's `mailboxId`; bulk splits per mailbox.** The existing
  mutation hooks already take explicit mailboxIds, so this is call-site work. Bulk selection groups
  rows by `mailboxId` and issues one `bulkEmails` request per mailbox (`Promise.allSettled`),
  reporting partial failures — same as mobile.
- **D5 — Domain cache keys + precise invalidation.** New key families
  `["domainEmails", domain, params]`, `["domainFolders", domain]`, `["domainSearch", domain, query]`.
  `useInvalidateEmailData` additionally invalidates the domain families of the mutated mailbox
  (derived with `domainOf(mailboxId)`), so an open All Inboxes view refreshes after any mutation,
  whichever screen fired it. No optimistic patching of domain lists in v1 (invalidate → refetch is
  enough); note rows may blink on star/read toggles until refetch lands.
- **D6 — Domain sidebar and header limits (same v1 limits as mobile).** New `DomainSidebar`:
  system folders with summed unread, no custom folders / labels / scheduled / import / settings.
  Header hides the settings gear and the agent toggle (agent is per-mailbox). Compose button: see D8.
- **D7 — Live updates: per-mailbox sockets, capped.** `useDomainLiveUpdates(domain, mailboxIds)`
  opens the existing `/api/v1/mailboxes/:id/events` socket for up to 8 mailboxes; beyond that no
  sockets (first-page polling + manual refresh remain). All sockets share ONE pending-scope set and
  ONE debounce flush (not one per socket) so a burst doesn't refetch N times; a flush invalidates
  the domain key families. Reconnect-with-backoff logic is reused from `lib/live.ts`.
- **D8 — Compose.** Reply / reply-all / forward from the reading pane are locked to the owning
  mailbox (falls out of D3 — `ComposePanel` uses `selectedMailboxId`). New-message compose from
  All Inboxes lists the domain's mailboxes in the existing From `<select>`, defaulting to the
  last-used mailbox per domain (localStorage) else the first; sending targets the chosen mailbox
  (id == address, so From ↔ mailboxId mapping is trivial; aliases map to their owning mailbox).
  This matches mobile v1. It is the last phase and can ship separately.
- **D9 — Home entry.** One "All inboxes" row at the top of each domain group with ≥ 2 accounts:
  icon tile, "All inboxes", "N mailboxes", unread badge = the domain's **Inbox** unread from
  `/domains/:domain/folders` (99+ capped, same style as sidebar counts). Link → `/domain/:domain`.
- **D10 — Row mailbox label = the address's local part** (mobile v1 choice; display names are not
  in the row payload and can be ambiguous). Rendered as a subtle chip next to the sender line, like
  the folder badge in search results.

## Phases

Each phase is shippable/reviewable on its own; PR slicing at the end.

### Phase 1 — Data layer (no UI)

1. **`app/types/index.ts`** — add to `Email`:
   ```ts
   /** Owning mailbox (== its address); present in domain lists, stamped client-side in mailbox lists. */
   mailboxId?: string;
   ```
   Add a response type (or keep it local to the queries file):
   ```ts
   export interface DomainEmailPage {
   	emails: Email[];
   	totalCount: number;
   	nextCursor: string | null;
   }
   ```
2. **`app/services/api.ts`** — wrappers (encodeURIComponent the domain; params as strings like the
   existing wrappers; `opts.signal` for TanStack abort):
   ```ts
   // Domain-wide "All inboxes": one merged list across every mailbox on a domain.
   listDomainEmails: (domain, params: Record<string, string>, opts?) =>
   	get<DomainEmailPage>(`/api/v1/domains/${encodeURIComponent(domain)}/emails`, { params, signal: opts?.signal }),
   searchDomainEmails: (domain, params: Record<string, string>, opts?) =>
   	get<DomainEmailPage>(`/api/v1/domains/${encodeURIComponent(domain)}/search`, { params, signal: opts?.signal }),
   listDomainFolders: (domain) =>
   	get<Folder[]>(`/api/v1/domains/${encodeURIComponent(domain)}/folders`),
   ```
3. **`app/queries/keys.ts`** — new families:
   ```ts
   domainEmails: { all: (domain) => ["domainEmails", domain] as const,
   	list: (domain, params) => ["domainEmails", domain, params] as const },
   domainFolders: { list: (domain) => ["domainFolders", domain] as const },
   domainSearch: { all: (domain) => ["domainSearch", domain] as const },
   ```
4. **`app/queries/domainInbox.ts`** (new):
   - `useDomainEmails(domain, folder, options?)` — `useInfiniteQuery`:
     `queryKey: domainEmails.list(domain, { folder })`,
     `queryFn: ({ pageParam, signal }) => api.listDomainEmails(domain, { folder, threaded: "true", limit: "25", ...(pageParam ? { cursor: pageParam } : {}) }, { signal })`,
     `initialPageParam: undefined as string | undefined`, `getNextPageParam: (last) => last.nextCursor ?? undefined`,
     `refetchInterval` per D2.
   - `useDomainFolders(domain, options?)` — plain `useQuery` on `listDomainFolders`.
   - `useDomainSearch(domain, query)` — `useInfiniteQuery`; build params with the existing
     `parseSearchQuery` exactly like `app/queries/search.ts`, plus `group: "thread"` and cursor.
5. **`app/queries/emails.ts`** — stamp `mailboxId` on per-mailbox lists so both scopes are uniform:
   in `useEmails` / `useSearchEmails` mapping, `emails.map((e) => ({ ...e, mailboxId: mailboxId! }))`.
   Extend `useInvalidateEmailData` (and the inline invalidations in `useUpdateEmail.onSettled` and
   `useMarkThreadRead.onSuccess`) with the D5 domain families via `domainOf(mailboxId)`.
6. **`app/lib/mailbox-groups.ts`** — add `mailboxesInDomain(mailboxes, domain)` (filter by
   `domainOf`) and `inboxUnread(folders: Folder[]): number` (`Folders.INBOX` unread, 0 if absent);
   tests in `mailbox-groups.test.ts`.
7. **`app/lib/bulk.ts`** — add `groupRowsByMailbox(rows: Email[]): Map<string, Email[]>`
   (falls back to a `""` key for rows without `mailboxId`); test it (mixed rows, ordering).
8. **`app/lib/live.ts`** — add `domainKeysForScope(scope: ChangeScope, domain: string)`:
   - `emails` → `domainEmails.all(domain)`, `domainFolders.list(domain)`, `domainSearch.all(domain)`
   - `folders` → `domainFolders.list(domain)`
   - `scheduled` → `[]` (nothing scheduled is visible in scope)
   - `all` → the emails set
   Extend `live.test.ts`.

### Phase 2 — Scope-aware selection (no visible change)

1. **`app/hooks/useUIStore.ts`** — add `selectedMailboxId: string | null`;
   `selectEmail: (id, mailboxId?) => set({ selectedEmailId: id, selectedMailboxId: mailboxId ?? null, isComposing: false })`;
   `closePanel` / `closeCompose` reset it.
2. **`app/components/EmailPanel.tsx`** — replace the `useParams` mailbox with
   `const mailboxId = selectedMailboxId ?? routeMailboxId` (line ~36). Everything downstream
   (Toolbar, ThreadMessage, SingleMessageView, drafts, moves, attachments) already funnels through
   that local and needs no change.
3. **`app/components/ComposePanel.tsx`** — same fallback for the `mailboxId` passed to
   `useComposeForm` and `RecipientInput` (contacts autocomplete is per-mailbox; the effective
   mailbox is the right scope for replies).
4. **`app/routes/email-list.tsx` / `search-results.tsx`** — pass `email.mailboxId` in the two
   `selectEmail` call sites and use `email.mailboxId ?? mailboxId` for the mark-read mutation on
   row click (rows are stamped as of Phase 1).

### Phase 3 — Domain shell (routes, layout, sidebar, header)

1. **`app/routes.ts`** — add (before the `*` catch-all):
   ```ts
   route("domain/:domain", "routes/domain.tsx", [
   	index("routes/domain-index.tsx"),
   	route("emails/:folder", "routes/domain-email-list.tsx"),
   	route("search", "routes/domain-search.tsx"),
   ]),
   ```
2. **`app/routes/domain-index.tsx`** — `<Navigate to="emails/inbox" replace />` (copy of
   `mailbox-index.tsx`).
3. **`app/routes/domain.tsx`** — mirror `mailbox.tsx`:
   - prefetch: `useDomainFolders(domain)` + `useMailboxes()` (feeds the sidebar, labels on rows,
     live-updates mailbox list, compose);
   - effect closing panel/sidebar when `domain` changes (like mailbox.tsx's mailboxId effect);
   - `useGlobalShortcuts()`, `Header`, `AirmailBand` (band always on — no settings/import here),
     `UndoSendBar`, `ShortcutsDialog`;
   - **no agent panel / agent sheet** (v1 limit);
   - live updates: Phase 7's `useDomainLiveUpdates` (stub: none until then).
4. **`app/components/DomainSidebar.tsx`** (new) — reuses `FolderLink` (extract it from
   `Sidebar.tsx` into `app/components/FolderLink.tsx` and import from both):
   - "Mailboxes" back link; identity block: "All inboxes" + the domain;
   - Compose button (D8 — if Phase 8 is deferred, render it disabled with a tooltip
     "Compose from a mailbox" or omit; pick one and keep 'c' consistent);
   - system folders from `useDomainFolders(domain)`, links
     `/domain/:domain/emails/:folderId`, summed unread badges;
   - nothing else (no custom folders / labels / scheduled / import / settings).
5. **`app/components/Header.tsx`** — read `domain` from params: search navigates to
   `/domain/${domain}/search?q=`; hide the settings gear and both agent buttons in domain scope.
6. **`app/hooks/useGlobalShortcuts.ts`** — when `domain` is in params, go-to chords navigate
   `/domain/${domain}/emails/${dest}`; guard `c` per the compose decision.

### Phase 4 — Domain email list

1. **Extract shared pieces from `email-list.tsx`** (pure move, no behavior change):
   `EmailListSkeleton` and `FolderEmptyState` → `app/components/airmail/ListStates.tsx`;
   optionally the row-shortcut switch → `app/hooks/useListShortcuts.ts` if it extracts cleanly
   (otherwise duplicate the small switch in the domain list with mailbox-aware targets).
2. **`app/components/EmailRow.tsx`** — optional `mailboxTag?: string` prop: a subtle chip by the
   sender line (style after the search-results folder badge: `Badge variant="outline"`-like,
   `text-xs`), rendered only when provided.
3. **`app/routes/domain-email-list.tsx`** (new), structured like `email-list.tsx` but:
   - `useDomainEmails(domain, folder)`; rows = `data.pages.flatMap((p) => p.emails)`;
     `totalCount` from page 0;
   - header: `getFolderDisplayName(folder)` (shared/folders) + conversation count + refresh
     (invalidates `domainEmails.all(domain)` and `domainFolders.list(domain)`);
   - rows: `EmailRow` with `mailboxTag={email.mailboxId.split("@")[0]}`,
     `mailboxEmail={email.mailboxId}` (avatar excludes the owning address);
   - row open: `selectEmail(email.id, email.mailboxId)`; mark read / thread read via
     `email.mailboxId`;
   - star / read / delete via `email.mailboxId`; day groups via existing `groupByDay`;
   - selection keyed by `` `${email.mailboxId}\u0000${email.id}` `` (mailboxes are separate DOs;
     ids are UUIDs so collisions are unlikely, but composite keys are free correctness); prune on
     refetch, clear on folder change;
   - `BulkToolbar` with **no labels** and move targets = the domain's system folders minus the
     current one (from `useDomainFolders`); `runBulk` groups rows with `groupRowsByMailbox`, sends
     one `useBulkAction` per mailbox via `Promise.allSettled`, toasts
     "Updated N of M conversations" on partial failure (single-mailbox path keeps today's toast);
   - keyboard shortcuts j/k/x/e/#/s/u with per-row mailboxId targets;
   - bottom: "Load more" `Button` (`hasNextPage ? fetchNextPage`, `loading={isFetchingNextPage}`)
     above an `IntersectionObserver` sentinel that auto-fetches; plus
     "End of list" muted text when `!hasNextPage`;
   - empty and error states reused from ListStates.
4. **`app/queries/emails.ts` `useBulkAction`** — no change needed (invalidation covers domain keys
   after Phase 1) but verify the success path refetches the open domain list.

### Phase 5 — Reading pane in scope (verification pass)

No new code beyond Phases 2–4; a checklist to run and fix:

- open a row from the domain list → `EmailPanel` fetches via `selectedMailboxId`; thread replies,
  attachments, source view, image preview all use the effective mailbox;
- star / unread / move (to owning mailbox's folders, including its custom ones) / delete hit the
  owning mailbox; folder counts in `DomainSidebar` update;
- reply / reply-all / forward open compose locked to the owning mailbox (signature, From alias
  default, drafts saved under it); draft edit/send from the pane works;
- Escape / j / k navigation keeps the right mailbox selected;
- `EmailRow` label chips still render (rows carry labels from the server merge).

### Phase 6 — Domain search

1. **`app/routes/domain-search.tsx`** (new) — mirror `search-results.tsx`:
   - `useDomainSearch(domain, urlQuery)`; "Load more" like the list; header count + back button to
     `/domain/:domain/emails/inbox`;
   - row markup: reuse the search row (extract `highlightTerms` + the row into
     `app/components/SearchResultRow.tsx` shared by both routes) and add a mailbox badge
     (local part) next to the folder badge;
   - row click: `selectEmail(email.id, email.mailboxId)` + mark-read via `email.mailboxId`;
   - operator tips / empty / error states unchanged.
2. `useSearchEmails` rows are stamped `mailboxId` (Phase 1) so the mailbox route keeps working
   unchanged.

### Phase 7 — Home entry + live updates

1. **`app/routes/home.tsx`** — in each `group` with `items.length >= 2`, render an
   `AllInboxesRow` above the mailbox rows: `RouterLink to={`/domain/${group.domain}`}`,
   `TrayIcon` in a rounded tinted tile (mirror `InitialsAvatar` sizing), title "All inboxes",
   subtitle "N mailboxes", unread badge from `useDomainFolders`. The row is its own component
   (`app/components/AllInboxesRow.tsx`) so the folders hook isn't called in a loop; enabled only
   for multi-mailbox groups; single-mailbox domains render nothing (acceptance criterion).
2. **`app/hooks/useDomainLiveUpdates.ts`** (new):
   - input: `domain`, `mailboxIds` (from `mailboxesInDomain(mailboxes, domain)` in the layout);
   - `LIVE_SOCKET_CAP = 8`: open sockets for the first 8 (list order), none beyond;
   - one shared `pending` scope-set + 250 ms flush (copy the mailbox hook's pattern), flushing
     `domainKeysForScope(scope, domain)`; on any socket open, invalidate
     `domainEmails.all(domain)` (catch-up after reconnect);
   - reconnect/backoff/keepalive identical to `useLiveUpdates` — extract the per-socket
     connect loop into a shared local helper rather than duplicating it;
   - wire into `routes/domain.tsx`.
3. **`app/lib/live.ts` tests** — `domainKeysForScope` cases; cap behavior is layout-level (hook
   test optional; the repo tests pure libs only).

### Phase 8 — Compose from All Inboxes (deferrable)

1. **`app/lib/compose-target.ts`** (new, tested): `lastUsedMailbox(domain)` /
   `rememberMailbox(domain, mailboxId)` (localStorage, namespaced key
   `agentic-inbox:compose-from:<domain>`); `defaultComposeMailbox(mailboxes, domain)` = last used
   that still exists, else first.
2. **`app/components/ComposePanel.tsx` + `app/hooks/useComposeForm.ts`** — when there is no route
   mailbox and no selected mailbox (new message in domain scope):
   - From `<select>` lists every domain mailbox (address + display name via `mailboxDisplayName`),
     defaulting per the helper; remember on send;
   - effective mailbox = the chosen one (`fromAddress` → mailbox; an alias option maps to its
     owning mailbox, resolved through `settings.aliases`);
   - send / schedule / draft / contacts autocomplete all target the effective mailbox;
   - reply/forward keep using `selectedMailboxId` (never the picker).
3. If this phase is deferred: omit the sidebar Compose button in domain scope and no-op the `c`
   shortcut there; replies/forwards from the pane still work (Phase 2).

## Testing

- **Unit (vitest, `app/**/*.test.ts` — repo convention is pure-lib tests):**
  - `mailbox-groups.test.ts`: `mailboxesInDomain` (case-insensitivity, no-domain address),
    `inboxUnread` (present / missing inbox).
  - `bulk.test.ts`: `groupRowsByMailbox` (mixed mailboxes, order preserved, no-mailbox fallback).
  - `live.test.ts`: `domainKeysForScope` for all four scopes.
  - compose-target (Phase 8): default selection, stale last-used falls back to first, persistence.
- **Gates:** `npm run test`, `npm run lint` (biome), `npm run typecheck` must pass. New files use
  tabs and the `SonicStar Solutions` Apache-2.0 header (like `app/components/EmailRow.tsx`).
- **Manual, against `npm run dev` with `DOMAINS` set and 2–3 mailboxes on one domain** (plus one
  single-mailbox domain):
  1. merged list order (newest first across mailboxes), day headers, unread weight, label chips;
  2. "Load more" past 25+ conversations — no duplicates, no gaps (archive a page-1 row, then load
     more; the row must not reappear and none may be skipped);
  3. row star/read/delete/move from All Inboxes visible in the owning mailbox's view and vice
     versa; sidebar counts update;
  4. bulk selection across mailboxes → per-mailbox requests; partial-failure toast (kill one DO id
     in dev via an invalid mailbox? simpler: trust allSettled + code review);
  5. search with operators (`from:`, `is:unread`, `has:attachment`, dates) and "Load more";
  6. reading pane: open, thread, attachment download, move, reply lands in the owning mailbox's
     Sent (and thread), draft save;
  7. single-mailbox domain shows no home entry; direct `/domain/<one-mailbox-domain>` URL still
     renders a working list;
  8. live: with ≤ 8 mailboxes, send mail to one mailbox (API or agent) → list + counts update
     without focus/refresh; with > 8 (or sockets closed) → first-page polling and manual refresh
     still update;
  9. unknown/unserved domain path (`/domain/nope.example`) → list error state with retry, no crash;
  10. mobile parity spot-check: same thread mailed to two mailboxes shows two rows (v1).

## Acceptance criteria → work items

| Criterion | Covered by |
|---|---|
| All Inboxes list, pagination, search, system folders work for a multi-mailbox domain | P1, P3, P4, P6 |
| Row actions hit the correct mailbox | P2 (selection carries mailbox), P4/P6 call sites, P5 checklist |
| Single-mailbox domains do not show the entry | P7 `items.length >= 2` gate |
| API wrappers for the three domain endpoints (cursor + filters) | P1.2 |
| Home/sidebar entry with unread counts from `/domains/:domain/folders` | P7.1, P3.4 |
| Live updates: per-mailbox sockets (cap ~8) or refresh on focus | P7.2 (sockets; polling fallback — `refetchOnWindowFocus` is globally off, noted in root.tsx) |

## Risks & edge cases

- **Infinite-query polling cost** — refetch all pages on interval: mitigated by polling only while
  one page is loaded (D2); if that proves noisy, drop polling and rely on sockets + manual refresh.
- **Selection id collisions across mailboxes** — UUIDs make this negligible; composite selection
  keys remove it anyway; `selectedEmailId` itself stays a plain id (open-row match only).
- **No optimistic patch for domain lists** — star/read toggle refetches the domain list (rows may
  blink). Acceptable v1; extend `useUpdateEmail.onMutate` to domain caches later if it bothers.
- **Socket count** — 8 sockets reconnecting in a storm share one flush; keepalive pings stay
  per-socket (45 s, cheap).
- **Configured mode home** (`emailAddresses` from config): the 2+ gate counts displayed accounts;
  auto-create fills the mailboxes immediately after, so an All Inboxes row can briefly list empty
  until creation lands (benign empty state).
- **Deleting a mailbox while its All Inboxes row is selected** — server merges only living
  mailboxes; the row disappears on refetch; mutation of a dead mailbox errors into the existing
  error toast paths.
- **Route param naming** — `domain` params contain dots; fine for React Router and the API layer
  encodes them.

## Out of scope (v1, matching mobile)

- Labels management, custom folders, scheduled send view, import, settings, and the agent inside
  All Inboxes (all per-mailbox).
- A domain-scoped WebSocket (optimization if mailbox counts grow).
- Cross-mailbox thread merging (same conversation in two mailboxes = two rows).
- Offline/caching behavior beyond TanStack's cache (web is always online; mobile needed Room).

## Rollout / branch structure

Issue #36 is the umbrella: `feature/all-inboxes-web` (cut from `main`) carries the whole feature,
and each phase is a sub-issue of #36 with its own branch and a PR **into `feature/all-inboxes-web`**
— never directly into `main`. When every phase lands, one final PR merges
`feature/all-inboxes-web` → `main`.

| Phase | Branch | PR target |
|---|---|---|
| 1 — Data layer | `feature/all-inboxes-web-p1-data-layer` | `feature/all-inboxes-web` |
| 2 — Scope-aware selection | `feature/all-inboxes-web-p2-scope-selection` | `feature/all-inboxes-web` |
| 3 — Domain shell | `feature/all-inboxes-web-p3-domain-shell` | `feature/all-inboxes-web` |
| 4 (+5 verification) — Domain email list | `feature/all-inboxes-web-p4-domain-list` | `feature/all-inboxes-web` |
| 6 — Domain search | `feature/all-inboxes-web-p6-domain-search` | `feature/all-inboxes-web` |
| 7 — Home entry + live updates | `feature/all-inboxes-web-p7-home-live-updates` | `feature/all-inboxes-web` |
| 8 — Compose From picker (optional) | `feature/all-inboxes-web-p8-compose-picker` | `feature/all-inboxes-web` |

Phase 5 is a verification checklist that produces no code of its own, so it rides in Phase 4's
sub-issue and PR. Land the phases in order (1 → 2 → 3 → 4 → 6 → 7; Phase 8 anytime after 3) —
each lists its dependencies above. Cut each phase branch from the current `feature/all-inboxes-web`
tip when work starts, and rebase on it if earlier phases landed in the meantime.

Deploy note (from the mobile plan): the backend already serves the routes, so the web changes can
deploy in any order — an older web client simply never links to the new views.
