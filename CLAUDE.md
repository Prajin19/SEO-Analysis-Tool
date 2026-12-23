# CLAUDE.md — project rules for Claude Code sessions

AI-powered SEO analysis tool (portfolio project). The owner must be able to explain every
design decision in an interview, so **explain the why (and the alternatives) for every
non-trivial choice**, and keep code conventional and readable.

## Working agreement

- Work one milestone at a time. Do not start the next milestone without explicit approval.
- Never commit, push, or create accounts/keys. The owner reviews diffs and commits.
- Real secrets live only in `server/.env` (git-ignored). Never print or log them.
- Stay inside this repository folder.

## Stack

TypeScript everywhere (strict). npm workspaces: `shared/` (Zod schemas + types), `server/`
(Node 24 + Express + MongoDB + BullMQ), `client/` (React 19 + Vite + TanStack Query + React
Router, added in Milestone 7).

## Commands

- `npm run lint` · `npm run format:check` · `npm run typecheck` · `npm test` (run all before handing work back)
- Redis-backed tests run only with `TEST_REDIS_URL=redis://127.0.0.1:6379` (a local Redis,
  e.g. `docker run --rm -d -p 127.0.0.1:6379:6379 redis:7`); run the suite with it before
  handing back rank/queue work.
- `npm run dev -w server` — run the server with reload (needs Redis and a replica-set MongoDB)
- `npm run db:setup -w server` — create collections/indexes (idempotent)
- `npm run dev -w client` — the web app on http://localhost:5173 (proxies `/api` to port 4000)

## Architecture rules

- Server layering: `routes → controllers → services → models`. Controllers parse/validate and
  shape responses; business logic lives in services; only models touch MongoDB.
- Validate all external input with Zod at the edge (env, request bodies, Gemini output).
- One error shape for every API error: `{ "error": { "code", "message", "details?" } }`.
- **SSRF rule:** every outbound request to a user-influenced URL goes through
  `server/src/net/safeHttp.ts`. Never call `fetch`/undici directly from scanner code.
- SEO metrics are computed deterministically in code. Gemini only interprets computed
  metrics and must return schema-validated JSON; a rules-based fallback always exists.
- Scan status and report status are separate; metrics must stay available if the AI fails.
- `rankings` is append-only, with one row per keyword per UTC check slot (6-hour slots by
  default: 00/06/12/18). Duplicates are prevented by the unique `runId` index plus the lease
  and retry logic in the rank worker. `runId = rank:{keywordId}:{slotStart}`
  (`yyyy-mm-ddTHH`, e.g. `rank:665f1c…:2026-11-27T06`). Rules:
  - Generate the runId **once, when the job is enqueued**, and store it in the BullMQ job data
    (`{ keywordId, runId, slotStart }`). The worker never recomputes it from the clock; retries
    reuse it, even after a slot boundary.
  - The BullMQ **jobId is a separate, colon-free id**, `rank-{keywordId}-{slotStart}`, because
    BullMQ custom job ids must not contain `:` (it's BullMQ's Redis key separator). The same
    rule applies to every queue: e.g. `report-{scanId}`, never `report:{scanId}`.
  - The SERP cache `serp:{runId}` (a plain Redis key, so colons are fine) has a TTL of
    2 × the check interval (12 h by default). That is the **intended recovery window, not a
    guaranteed maximum**: Render sleep and GitHub Actions delays can exceed it. A retry after
    its slot has ended may only finish from the cached response. If the cache has expired,
    it skips with **no Serper request**.
  - Claims are **owner-only, atomic, fenced leases** (`keywordRepository.ts`):
    - Acquire with a single `findOneAndUpdate`, never a read followed by an update. Success
      means a document was returned. Acquire only if the keyword is due (or already claimed by
      the same runId) **and** unclaimed, claimed by the same runId, or stale. Every acquire,
      including a retry of the same run, writes a **new random `claimToken`**.
    - A claim is **stale only when `claimedAt < now − 15 min`**. `claimedAt` is set to `now` on
      every acquire and every renewal.
    - Renew (`updateOne({ _id, claimRunId, claimToken }, { $set: { claimedAt: now } })`) right
      before the Serper call and before the commit. If the renewal matches nothing, the claim
      was lost: stop with no Serper call and no write. A run has a ~2 min time budget, checked
      before the Serper call and before the commit (well below 15 min).
    - Release only with `updateOne({ _id, claimRunId, claimToken }, …)`, so a job can never
      release another attempt's lease.
    - Reconcile clears a stale claim only with an exact compare-and-clear on the observed
      `claimRunId`, `claimToken` **and** `claimedAt` (plus `claimedAt < cutoff`).
  - **Commit in one transaction** (`rankRunCommit.ts`; MongoDB must be a replica set): the
    fenced keyword completion runs first and requires the current token and a lease that is
    live at the time of **that transaction attempt** (read the clock inside the callback, which
    the driver may retry); then the snapshot insert. Never insert a snapshot outside this
    transaction: the unique `runId` alone doesn't establish lease ownership.
  - Serper is called only through `serpStore.getOrFetch` (cache → single-flight lock → daily
    credit cap `SERPER_DAILY_CAP` → Serper → cache), never directly from the worker.
  - The next due time is the **next UTC slot boundary** (slotStart + interval), never
    `now + interval`, so late checks don't drift.
  - Two ticks in the same slot must produce one ranking row.
  - A slot that's missed entirely is skipped, never backfilled.
  - The interval comes from `RANK_CHECK_INTERVAL_HOURS`: 6 (default), 8, 12 or 24 (divides 24,
    at most 4 checks a day).
  - **Vercel (`vercel.ts` → `onDemand.ts`, decision 029):** nothing runs between requests and several
    copies may run at once. Workers run only through `drain()`, never `start()`; the daily call
    `/api/cron/daily` replaces the timer; the interval is always 24 h. Never keep state that must be
    shared (such as rate limits) in process memory there.
  - Every Redis key the rank code writes must be prefixable for tests; tests use only a local
    Redis via `TEST_REDIS_URL`, never Upstash.

## Code style

- ESM with NodeNext resolution: relative imports end in `.js` (e.g. `./config/env.js`)
  even though the source file is `.ts`.
- Prettier formats; ESLint lints. Prefer small pure functions that are easy to unit-test.
- Tests live in `server/test/**` and use Vitest.
- **Client:** `moduleResolution: "Bundler"` (Vite resolves imports), so client imports have no
  `.js` endings. All API calls go through `client/src/api/` (ESLint forbids `fetch` elsewhere);
  responses are validated with the `@seo/shared` schemas, never redefined in the client. The
  session is only the HttpOnly cookie: never store tokens in `localStorage`. Client tests live
  in `client/test/**` (Vitest + React Testing Library + MSW; no real server).
