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
(Node 24 + Express + MongoDB + BullMQ), `client/` (React + Vite, added in Milestone 7).

## Commands

- `npm run lint` · `npm run format:check` · `npm run typecheck` · `npm test` (run all before handing work back)
- `npm run dev -w server` — run the server with reload
- `npm run db:setup -w server` — create collections/indexes (idempotent)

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
- `rankings` is append-only, with one row per keyword per 6-hour UTC slot (00/06/12/18).
  Duplicates are prevented by the unique `runId` index plus the claim/retry logic in the
  rank worker. `runId = rank:{keywordId}:{slotStart}` (`yyyy-mm-ddTHH`, e.g.
  `rank:665f1c…:2026-11-27T06`). Rules:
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
  - Claims are **owner-only, atomic leases**:
    - Acquire with a single `findOneAndUpdate`, never a read followed by an update. Success
      means a document was returned. Acquire only if the keyword is unclaimed, already claimed
      by the same runId, or stale.
    - A claim is **stale only when `claimedAt < now − 15 min`**. `claimedAt` is set to `now` on
      every acquire and every renewal.
    - Renew (`updateOne({ _id, claimRunId: runId }, { $set: { claimedAt: now } })`) right
      before the Serper call and the insert. If the renewal matches nothing, the claim was
      lost: stop with no Serper call and no insert. Jobs have a hard timeout well below 15 min.
    - Release only with `updateOne({ _id, claimRunId: runId }, …)`, so a job can never release
      another worker's active claim.
    - Reconcile clears a stale claim only with an exact compare-and-clear on the observed
      `claimRunId` **and** `claimedAt` (plus `claimedAt < cutoff`).
  - The next due time is the **next UTC slot boundary** (slotStart + interval), never
    `now + interval`, so late checks don't drift.
  - Two ticks in the same slot must produce one ranking row.
  - A slot that's missed entirely is skipped, never backfilled.
  - The interval comes from `RANK_CHECK_INTERVAL_HOURS` (default 6, must divide 24).

## Code style

- ESM with NodeNext resolution: relative imports end in `.js` (e.g. `./config/env.js`)
  even though the source file is `.ts`.
- Prettier formats; ESLint lints. Prefer small pure functions that are easy to unit-test.
- Tests live in `server/test/**` and use Vitest.
