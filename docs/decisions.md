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

**Rules for the Milestone 9 implementation:**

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
