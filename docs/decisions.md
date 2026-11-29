# Decision log

One entry per significant decision. Write the "Why" in your own words. That is your interview
preparation.

Template:

```
## NNN — Title (Milestone N, YYYY-MM-DD)
**Decision:** what we chose.
**Why:** the problem it solves and the reasoning.
**Alternatives considered:** what else was possible and why it lost.
**Consequences / trade-offs:** what we accept by choosing this.
```

---

## 001: npm workspaces monorepo (Milestone 0)

**Decision:** One repository with `shared/`, `server/` and (later) `client/` packages.

**Why:**

**Alternatives considered:** separate repositories; a single package with no workspaces; Nx/Turborepo.

**Consequences / trade-offs:**

## 002: TypeScript in strict mode (Milestone 0)

**Decision:**

**Why:**

**Alternatives considered:** JavaScript + Zod only.

**Consequences / trade-offs:**

## 003: Fail-fast, Zod-validated environment config (Milestone 0)

**Decision:**

**Why:**

**Alternatives considered:** reading `process.env` directly wherever needed.

**Consequences / trade-offs:**

## 004: Rankings stored in a regular collection with a unique, slot-based `runId` (Milestone 0)

**Decision:** `rankings` is a normal MongoDB collection with one row per keyword per 6-hour UTC
slot (00, 06, 12, 18). It has a unique index on `runId` and a `{keywordId: 1, checkedAt: -1}`
index for history queries.

`runId = rank:{keywordId}:{slotStart}`, where `slotStart` is the time rounded down to the slot
boundary, formatted `yyyy-mm-ddTHH` (e.g. `rank:665f1c…:2026-11-27T06`).

**Why:**

- Time-series collections don't support unique indexes. The unique `runId` makes a retried
  insert fail harmlessly (`E11000`), so a worker crash can't create a duplicate row.
- Because the `runId` already contains the keywordId, one `runId` can never refer to more than
  one keyword. That is why `{runId: 1}` alone is enough, and a compound
  `{keywordId: 1, runId: 1}` unique index would add nothing.
- A day-based runId (`yyyy-mm-dd`) would allow only one row per day, which conflicts with the
  six-hourly schedule. A slot-based runId keeps one row per slot.

**Rules for the implementation (built in Milestone 5):**

> **Update (Milestone 5):** the rules below were implemented with three refinements, recorded
> in later entries. Each lease acquisition also gets a random fencing token, and renew,
> complete and release check it (012). The snapshot is stored in the same transaction that
> completes the run, and only while the lease is still live, so a stale or superseded attempt
> stores nothing and the "same-run concurrency" note in rule 8 no longer applies (013). The
> interval must be 6, 8, 12 or 24 hours (010).

1. The runId is generated **once, when the job is enqueued**, and stored in the BullMQ job data
   (`{ keywordId, runId, slotStart }`).
2. The BullMQ **jobId is separate and colon-free**: `rank-{keywordId}-{slotStart}` (e.g.
   `rank-665f1c…-2026-11-27T06`). BullMQ custom job ids must not contain `:`, because BullMQ
   uses it as its Redis key separator. The MongoDB `runId` keeps the readable `rank:…:…` form.
   Both ids come from the same `(keywordId, slotStart)` pair, so they always identify the same run.
3. Retries reuse the original runId. The worker never recomputes it from the current time, so
   a retry that runs after a slot boundary can't become a new run.
4. The next due time is the **next UTC slot boundary** (`slotStart + interval`), not
   `now + interval`. Otherwise a check that ran late at 06:40 would be due at 12:40, the 12:00
   tick would skip it, and the keyword would drift to checks every 12 hours.
5. Two scheduler ticks in the same slot must not create duplicate rows. The BullMQ jobId, the
   claim, and the unique `runId` index each prevent that.
6. A slot that is missed entirely is **skipped, not backfilled**. The next tick checks the
   current slot once.
7. **SERP cache TTL = 2 × interval (12 h by default): an intended recovery window, not a
   guarantee. A stale-slot guard handles anything later.**
   - Normal retries: 3 attempts with exponential backoff from 30 s, so the gaps are 30 s and
     60 s. Including Serper timeouts and limiter queueing, these usually finish within minutes.
   - Expected worst case: Render puts the process to sleep between retries. Delayed jobs wait
     in Redis and normally resume at the next wake-up, about one tick (~6 h) plus cold start.
     The 12 h TTL is sized for that.
   - **Not guaranteed:** Render cold starts, failed wake-ups and GitHub Actions schedule
     delays can push a retry past the TTL. Correctness must not depend on the TTL.
   - Stale-slot guard: a retry that runs after its slot has ended (`now ≥ slotStart + interval`)
     may only finish from the cached response. If the cache is missing or expired, it releases
     its own claim and exits as `skipped`, with **no Serper request** and no row. The next tick
     checks the current slot instead. That's the same "skip, don't backfill" rule as above.
   - Inside the slot, an expired cache costs at most one extra Serper credit, still capped.
     It never causes a duplicate row: the unique `runId` index prevents that on its own.
8. **Claims are owner-only, atomic, and expire as a lease.**
   - **Stale, precisely:** a claim is stale only when `claimedAt < cutoff`, where
     `cutoff = now − 15 min` (`CLAIM_STALE_MS = 15 × 60 × 1000`). A claim with
     `claimedAt ≥ cutoff` is active, and no other run may take it.
   - **Atomic acquire:** claiming is one `findOneAndUpdate`. Its filter checks two things: the
     keyword is due (or already claimed by this same runId), and it isn't actively held by
     another run (`claimRunId` absent, equal to this runId, or `claimedAt < cutoff`). It sets
     `{ claimRunId: runId, claimedAt: now }` and returns the updated document. The claim
     succeeded if and only if a document came back. Never read first and update separately:
     between a read and a write, two workers could both believe they own the claim. MongoDB
     applies a single-document `findOneAndUpdate` atomically, so of two racing workers with
     different runIds, only the first matches. The second is then checked against the
     already-updated document and matches nothing.
   - **Refresh on acquire and renew:** `claimedAt` is set to `now` on every successful acquire,
     including a retry of the same run re-entering, and on every renewal.
   - **Renew before the threshold:** a check is designed to take seconds. It has a hard
     per-job timeout well below 15 min (about 2 min), so renewal is a safety net, not the
     normal path. If a run could ever legitimately exceed 15 min, it must renew before the
     threshold. The worker therefore renews immediately before each expensive or side-effecting
     step: the Serper call and the ranking insert. Renewal is
     `updateOne({ _id, claimRunId: runId }, { $set: { claimedAt: now } })`. If it matches
     nothing, the claim was lost, so the worker stops right away, with no Serper call and no
     insert.
   - **Releasing** a claim (stale-slot skip, error path, or finishing) is always the
     conditional `updateOne({ _id, claimRunId: runId }, …)`. If another run has since taken
     the claim, the filter matches nothing and the update is a harmless no-op. A job can never
     release a claim it doesn't own.
   - **Reconcile** reads the stale candidates, then clears each with an exact compare-and-clear:
     `updateOne({ _id, claimRunId: observedRunId, claimedAt: { $eq: observedClaimedAt, $lt: cutoff } }, { $unset: { claimRunId: '', claimedAt: '' } })`.
     Matching the exact observed `claimedAt`, not just the runId, means a claim that was renewed
     or re-acquired after reconcile read it is left alone, even by the same runId.
   - **Same-run concurrency:** BullMQ normally runs one job id at a time. In the stalled-job
     case, two attempts of the _same_ runId can both hold the claim. That is safe by design:
     both read the same `serp:{runId}` cache entry, and the unique `runId` index lets only one
     insert succeed.
   - **One clock:** `now` and `cutoff` come from the same source within each operation.
     Workers run in one process today. If they ever run on several machines, compute the time
     on the database server instead (`$$NOW` in a pipeline update), so clock differences
     between machines can't make a fresh claim look stale.
9. The interval is `RANK_CHECK_INTERVAL_HOURS` (default 6, must divide 24). Setting it to 24
   gives daily snapshots in the same format (`…T00`), with no migration.

**Alternatives considered:** a MongoDB time-series collection (kept as a future
optimization); an array embedded in the keyword document (unbounded growth); one daily
snapshot (4× cheaper in Serper credits, and closer to what commercial rank trackers do, but
gives a less detailed history chart).

**Consequences / trade-offs:**

- Two ids per run: `runId` (MongoDB, `rank:…:…`) and jobId (BullMQ, `rank-…-…`). Both are
  built by one helper from the same inputs, so they can't drift apart.
- 4 Serper calls per keyword per day. With 3 keywords the free 2,500 credits last about 200
  days, and the 50/day cap bounds the worst case.

## 005: Analyzers are pure functions over one shared parse (Milestone 1)

**Decision:** The HTML is parsed once with Cheerio (`createAnalyzerContext`), and each analyzer
is a pure function `(context) → measurements`. `analyzePage()` combines them and validates the
result with the shared Zod schema.

**Why:**

**Alternatives considered:** each analyzer parsing the HTML itself; analyzer classes or a
plugin registry; using regular expressions on raw HTML instead of a parser.

**Consequences / trade-offs:**

## 006: Measurements are separate from recommendations (Milestone 1)

**Decision:** Metrics contain only facts (counts, texts, lengths, URLs). The recommended ranges
(title 30–60, description 70–160 code points) live in `thresholds.ts` and are not applied in
Milestone 1.

**Why:**

**Alternatives considered:** storing "ok"/"too long" flags directly in the metrics.

**Consequences / trade-offs:**

## 007: Text length in NFC-normalized Unicode code points (Milestone 1)

**Decision:**

**Why:**

**Alternatives considered:** JavaScript `.length` (UTF-16 units); grapheme clusters
(`Intl.Segmenter`); pixel width, which is what Google actually truncates by.

**Consequences / trade-offs:**

## 008: Internal links ignore "www.", canonical host comparison does not (Milestone 1)

**Decision:**

**Why:**

**Alternatives considered:** treating all subdomains as internal, which needs a public-suffix
list (a new dependency).

**Consequences / trade-offs:**

## 009: BullMQ 5 with ioredis for background jobs (Milestone 5)

**Decision:** Rank checks run as BullMQ 5 jobs (`bullmq@^5.81`), with `ioredis` pinned to the
exact version BullMQ itself uses, so our connections are the ones BullMQ expects. The queue
and the worker each get their own Redis connection; `rediss://` (TLS) is required in
production (Upstash), `redis://` is allowed locally.

**Why:** Rank checks need work that survives restarts and failures. BullMQ keeps jobs in Redis,
so they persist across process restarts; it retries failed jobs with backoff; it treats a
deterministic job id (`rank-{keywordId}-{slot}`) as already enqueued, which deduplicates ticks
within a slot; and its stalled-job check re-queues a job whose worker died mid-run. Building
those guarantees by hand would be more code and more risk.

**Alternatives considered:** BullMQ 6 (newer, with reworked Redis backends; most Upstash and
BullMQ guidance still targets 5.x); `node-redis` (BullMQ can't use it); a cron job with no
queue (no retries, deduplication or stalled-job recovery).

**Consequences / trade-offs:**

- Redis becomes a required dependency of the API server, locally and in production.
- Connections need explicit lifecycle management: a fail-fast PING at startup, separate queue
  and worker connections, and an orderly close on shutdown.
- BullMQ uses Redis commands continuously, even when idle, which counts against a hosted plan's
  command limit.

## 010: Check interval limited to 6, 8, 12 or 24 hours (Milestone 5)

**Decision:** `RANK_CHECK_INTERVAL_HOURS` must divide 24 (so every day has the same UTC slots,
starting at 00:00) and allow at most 4 checks a day. Only 6, 8, 12 and 24 satisfy both. Any
other value is rejected at startup.

**Why:** An interval that divides 24 gives every day the same UTC slots, starting at 00:00, so
slot boundaries, run ids and the next due time are predictable and easy to reason about.
Allowing at most 4 checks a day keeps Serper credit consumption under control: it limits each
keyword to at most 4 scheduled checks a day. That is not a limit on total requests, because a
failed check can be retried (up to 3 attempts per job) and repeat its Serper request when no
cached response exists; the daily cap bounds those.

**Alternatives considered:** any divisor of 24, including 1–4 hours (up to 24 checks and
credits per keyword per day); a free-form interval (slots would no longer line up with days).

**Consequences / trade-offs:**

- No arbitrary frequencies (for example every 5 hours, or hourly).
- Shorter intervals give fresher rankings but cost more; 6 hours is the most frequent option,
  and 24 hours the cheapest.

## 011: A persistent job scheduler plus a tick at startup (Milestone 5)

**Decision:** A BullMQ job scheduler (`rank-tick`, cron `5 */{interval} * * *` in UTC) ticks 5
minutes after every slot boundary, and the server also ticks once when it starts. A tick
enqueues the current slot for every due keyword; creating a keyword enqueues its own check at
once. Missed slots are skipped, never backfilled.

**Why:** A persistent scheduler stored in Redis drives the recurring checks without depending
on one process's timers. The tick at startup recovers after downtime: keywords that became due
while the server was asleep or restarting are picked up straight away. Missed slots are skipped
rather than backfilled, because checking a ranking for a slot that has already passed would
spend credits on stale data.

**Alternatives considered:** only an in-process timer (lost while the process sleeps or
restarts); only an external wake-up such as GitHub Actions calling the API (deferred to the
deployment milestone); backfilling missed slots (spends credits on stale data).

**Consequences / trade-offs:**

- Checks can be delayed: by up to 5 minutes after a boundary normally, and until the next start
  or tick if the process was down.
- Missed historical slots are never reconstructed, so the history can have gaps.

## 012: A fencing token on every rank-check lease (Milestone 5)

**Decision:** Every lease acquisition writes a new random `claimToken`, even when the same run
re-acquires its own lease (a BullMQ retry). Renew, complete and release all filter on
`{ _id, claimRunId, claimToken }`; reconcile compares the observed `claimRunId`,
`claimToken` and `claimedAt` exactly before clearing a stale lease.

**Why:** A BullMQ retry, or a stalled job that is re-queued, is another attempt of the same
run, with the same runId. A fresh random token on every acquisition tells those attempts apart:
once a newer attempt has acquired the lease, an older (stale) attempt's renew, complete or
release matches nothing, so it can never modify the newer lease.

**Alternatives considered:** filtering on `claimRunId` alone (two attempts of the same run would
share one lease and could not be told apart); an incrementing version number instead of a
random token.

**Consequences / trade-offs:**

- Every lease operation has to carry and check the token, which adds handling and makes the
  repository more complex.
- Two attempts of the same run can briefly both believe they hold the lease, but only the
  latest can renew or commit; at worst the older one makes one extra Serper request.

## 013: Snapshot and run completion saved in one transaction (Milestone 5)

**Decision:** A finished check is committed in one MongoDB transaction: first the fenced
keyword update (current token, and a lease that is still live at the time of that transaction
attempt), then the snapshot insert. If the lease check fails, nothing is written; if the insert
fails, the keyword update is rolled back. The unique `runId` index still guarantees one row per
slot.

**Why:** Completing the keyword's run and inserting the snapshot must happen together: either
both or neither. Doing both in one transaction makes them atomic, so a crash can't leave one
without the other. The fenced keyword update inside the same transaction checks live lease
ownership (the current token, and a lease that is still live at the time of that attempt), so a
stale or superseded attempt stores nothing, even if it gets there first.

**Alternatives considered:** inserting the snapshot on its own and treating a duplicate-key error
as success (a stale attempt that inserts first would win, and a crash between insert and
completion leaves an inconsistent state); an "outbox" that writes the result into the keyword
document and copies it to `rankings` later (needs no replica set, but every run must repair a
possibly missing copy).

**Consequences / trade-offs:**

- MongoDB must run as a replica set: Atlas always does, and local development and tests use a
  one-member replica set.
- Transaction retries need care: the driver may run the callback more than once, so the lease
  check has to read the clock inside each attempt.
