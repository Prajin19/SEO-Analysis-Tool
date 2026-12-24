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

## 014: A fixed-weight, deterministic SEO score (scan dashboard)

**Decision:** The dashboard's 0–100 score is computed by `scoreChecks` in `shared/` from the
pass / warn / fail checks: each of the 8 sections has a fixed weight (indexing 20; title and
links 15; meta description, headings, canonical, images and performance 10; total 100) and
earns all of it for a pass, half for a warning and nothing for a fail. Bands follow Lighthouse
(90+ good, 50–89 needs work, below 50 poor). The fix list is ordered by section weight ×
severity (fail 2, warn 1), and every warning and problem carries a concrete fix.

**Why:** A score is only useful if a user can see why it is what it is and what would raise it.
With fixed weights, every lost point traces back to one section and one finding. Keeping it in
`shared/` as a pure function means the browser, the server and the AI report (Milestone 6) all
use the same number, in line with the rule that metrics are computed in code and the AI only
interprets them. Computing it in the browser from the stored result needs no API or database
change, and every past scan gets a dashboard too.

**Alternatives considered:** a learned or statistically fitted weighting (there is no labelled
data, and it couldn't be explained); scoring each finding separately (a page with many small
warnings in one section would be punished more than one with a single serious failure);
storing the score on the scan (it would go stale whenever the rules change; recomputing is
cheap).

**Consequences / trade-offs:**

- The weights are a judgement call, documented in one place (`SECTION_WEIGHTS`) and covered by
  tests, including one that they add up to 100.
- Several findings in one section cost that section once: the score shows which areas need
  work, and the fix list shows every individual issue.
- Changing a weight or a rule changes the score of old scans as well. That is intended: scores
  stay comparable because they always use the current rules.

## 015: Reports run in a background queue, one job per scan (Milestone 6)

**Decision:** When a scan completes, its `reportStatus` becomes `pending` and a BullMQ job
`report-{scanId}` is queued on a separate `report` queue. A worker (1 job at a time, at most
1 every 4 s) writes the report and stores it on the scan with `reportStatus: 'completed'`. The
client polls `GET /api/scans/:id` every 2 s while the report is pending or generating.

**Why:** A Gemini call takes seconds and can fail. Doing it inside `POST /api/scans` would make
every scan slower and let an AI outage break scanning. The queue keeps the two independent (the
metrics are shown at once; the report follows), gives retries with backoff for free, and reuses
the Redis and BullMQ setup that rank tracking already needs. Status transitions are conditional
updates (`pending → generating → completed`, never from `completed`), so a job that runs twice
(a retry, or a restart re-queuing it) can't write a second report.

**Alternatives considered:** generating the report synchronously in the scan request (simple,
but slow and fragile); generating it on demand when the user opens the scan (every view could
cost an AI call, and two open tabs would race); Server-Sent Events or WebSockets instead of
polling (real-time, but a lot more moving parts for one update that arrives within seconds).

**Consequences / trade-offs:**

- If Redis is unreachable when a scan finishes, the scan still succeeds and the report stays
  `pending`; the next startup queues every open report again (`findOpenReports`, indexed on
  `reportStatus`).
- A report job cut off by a shutdown stays `generating` and is resumed the same way.
- Polling costs one small request every 2 s per open scan page, only while a report is on its way.

## 016: Gemini only interprets computed checks; its answer is validated and grounded (Milestone 6)

**Decision:** Gemini receives the computed checks (status, weight and findings for each
section), the score our code computed, and three short page texts (title, meta description,
first H1s), never the HTML. It must return JSON (`summary` plus up to 10 items with section,
priority, title, explanation and fix). The answer is used only if it passes the Zod schema
**and** a grounding check: every item is about a section that warns or fails, and every failing
section has an item. The score is never taken from the AI.

**Why:** An LLM is good at explaining and prioritizing, and bad at measuring. Giving it only
our measurements means it can't contradict them, and the grounding check turns "the AI might
invent problems or skip the serious one" from a hope into a rule the code enforces. The page
texts are untrusted (anyone can write a title that says "ignore your instructions"), so they
are truncated, sent as JSON string values, and the instructions say to treat them as data. What
bounds the damage is the validation and that the report is shown as plain text.

**Alternatives considered:** sending the raw HTML (more tokens, more injection surface, and the
model would re-measure things we already measured); letting the AI produce the score (not
reproducible or explainable, see decision 014); relying on the API's built-in schema enforcement
alone (its field names have changed between API versions, and it doesn't check grounding).

**Consequences / trade-offs:**

- An answer that is valid JSON but mentions a passing section is thrown away whole, even if the
  rest was good. That is deliberate: a partly invented report is worse than the rules report.
- The prompt and the rules are both tested without calling Gemini (a fake client).

## 017: A rules-based report is always the fallback (Milestone 6)

**Decision:** `buildRulesReport` in `shared/` turns the same checks into a report (every
warning and problem from `fixList`, priority labels from section weight × severity, and a
one-sentence rationale per section). It is used when there is no `GEMINI_API_KEY`, the daily
cap (`GEMINI_DAILY_CAP`, a Redis counter per UTC day like Serper's) is reached, Gemini fails on
the final attempt, or its answer fails validation. The stored report says which (`source` and
`fallbackReason`), and the client shows it.

**Why:** A completed scan should always end up with a report, whatever happens to an external
service. Temporary errors (429, 5xx, timeouts) are retried twice (10 s, then 20 s); permanent ones
(bad key, blocked prompt, invalid answer) fall back at once, because retrying would spend calls
without changing the result. Showing the source keeps the user informed instead of passing a
rules report off as AI.

**Alternatives considered:** marking the report `failed` whenever the AI fails (the user gets
nothing although we have everything needed for a useful report); retrying invalid answers (same
prompt, likely the same kind of answer, and each try costs quota).

**Consequences / trade-offs:**

- The app works fully, and every test runs, with no AI account at all.
- `reportStatus: 'failed'` now only happens when even storing the report fails after all
  attempts (e.g. the database is down).

## 018: A hand-written Gemini REST client, model configurable (Milestone 6)

**Decision:** `server/src/report/geminiClient.ts` makes one `fetch` POST to
`generateContent`, with the key in the `x-goog-api-key` header, `responseMimeType:
application/json`, temperature 0.2 and a 30 s timeout. Errors are classified like Serper's
(`retryable` or not). The model comes from `GEMINI_MODEL` (default `gemini-3.5-flash-lite`).

**Why:** It is one endpoint and one request shape; a small client keeps the request, timeout and
error handling visible and testable with a fake `fetch`, with no SDK dependency to keep up with.
The key goes in a header so it can never appear in a logged URL. The model is configurable
because Gemini model names change often (`gemini-2.5-flash` was shut down on 1 December 2026),
so a retirement means changing an environment variable, not code.

**Alternatives considered:** Google's official SDK (more features than we need, and its API has
changed several times); the key as a `?key=` query parameter (simpler, but URLs end up in logs).

**Consequences / trade-offs:**

- The default model name should be checked against Google's model list before deploying; an
  unknown model makes every call fail with `GEMINI_REJECTED`, so reports fall back to rules.
- Thinking models may return reasoning parts; the client ignores parts marked `thought` and
  strips a Markdown code fence if the model adds one.

## 019: Docker Compose for the whole stack, with nginx as the single origin

**Decision:** `compose.yaml` runs four services: `mongo` (MongoDB 8 as a one-member replica set,
initiated by its own health check), `redis` (append-only persistence, `noeviction`), `api` (the
Express API and both workers) and `web` (nginx serving the built client and forwarding `/api`
to the API). One multi-stage `Dockerfile` builds the `api` and `web` images. Only nginx gets a
port, bound to `127.0.0.1:8080`. Secrets come from `server/.env` at run time; the connection
settings are fixed in the Compose file.

**Why:**

- **Anyone can run the app with one command**, and get the same versions of MongoDB, Redis and
  Node that it was tested with.
- **Same origin, as in production.** nginx puts the app and the API on one origin, the same
  arrangement REFERENCE.md recommends for production. The session cookie stays first-party, no
  CORS is needed, and the CSRF Origin check works unchanged.
- **Real client IPs for rate limits.** nginx overwrites `X-Forwarded-For` with the client's
  address, so with `TRUST_PROXY=1` the per-IP login limit sees the real client and can't be fooled.
- **Ordered startup.** Health checks start services in a safe order: MongoDB must be a writable
  primary (transactions need it), Redis must answer PING, and the API must pass `/api/health`
  before nginx starts.
- **Graceful shutdown.** The API runs as `node --import tsx`, in the container's main process,
  so `docker stop` delivers SIGTERM to the app's own handler. `stop_grace_period` (50 s) is
  longer than the app's 45 s shutdown wait.
- **Redis settings.** BullMQ needs `noeviction` and benefits from persistence: an evicted job
  key is a lost job.

**Alternatives considered:**

- The Vite dev server in a container: not how the app is meant to be served, and it needs
  source mounts.
- Express serving the static files: one container fewer, but it mixes concerns and loses
  nginx's caching headers.
- Publishing MongoDB and Redis ports: convenient for debugging, but nothing outside needs them,
  and unauthenticated databases shouldn't listen on the host.
- Compiling the server to JavaScript for a smaller image: `shared/` is consumed as TypeScript
  source, so that needs a build step for both workspaces. Running through tsx is exactly what
  `npm start` already does.

**Consequences / trade-offs:**

- **Large API image.** About 660 MB, because it includes dev dependencies (tsx comes from them).
  A compiled build would shrink it.
- **Local use only.** `NODE_ENV=development` and plain http; production needs HTTPS,
  `NODE_ENV=production` and a `rediss://` Redis (which the app enforces).
- **Checked in CI.** A `docker` job builds both images, starts the stack with random throwaway
  secrets, and smoke-tests it through nginx (health, a deep link, CSRF rejection), so the setup
  can't silently break.
- **IPv6 workaround.** IPv6 is enabled on the Compose network, and builds use the host network.
  On an IPv6-only internet connection, Docker's default IPv4-only network leaves containers
  with no way out (found while building this). Both settings are harmless on IPv4 networks.

## 020: NAT64 addresses are judged by the IPv4 address they carry

**Decision:** The SSRF policy (`isPublicAddress` in `server/src/net/ipPolicy.ts`) unwraps an
address in the well-known NAT64 prefix `64:ff9b::/96` (RFC 6052) and judges the IPv4 address in
its last 32 bits, exactly like an IPv4-mapped address (`::ffff:a.b.c.d`). `64:ff9b::d818:3910`
(216.24.57.16) is allowed; `64:ff9b::7f00:1` (127.0.0.1) and `64:ff9b::a9fe:a9fe` (the
169.254.169.254 metadata endpoint) are still refused. The local-use prefix `64:ff9b:1::/48`,
6to4 and Teredo stay refused as before.

**Why:** On IPv6-only networks with DNS64, the resolver answers a site that has only IPv4
addresses with synthesized `64:ff9b::…` addresses, and the network's NAT64 gateway connects to
exactly the embedded IPv4 address. The guard refuses a host if any of its addresses is
non-public, so the old rule (the whole NAT64 range refused) blocked every IPv4-only site on such
networks, for example a site hosted on Render. Found in manual testing on an IPv6-only
connection. Judging the embedded address keeps the protection: the reachable target is that
IPv4 address, and it must pass the same allow-list.

**Alternatives considered:** connecting only to a host's IPv4 addresses (impossible on an
IPv6-only network, so every such scan would fail with a network error); allowing the whole
NAT64 range (would let `64:ff9b::7f00:1` reach the gateway's view of 127.0.0.1 or private
ranges); also unwrapping `64:ff9b:1::/48` (it is for local, network-specific translators whose
behaviour we can't assume).

**Consequences / trade-offs:**

- The decision relies on the network's NAT64 gateway translating to the embedded address, which
  is what RFC 6052 defines for this prefix.
- Tests cover a public, a loopback, a private and a metadata-endpoint address inside the prefix,
  and the local-use prefix.

## 021: An editorial ink-on-white visual style for the web client

**Decision:** The client's look follows a supplied design reference (a third-party analysis of
an editorial enterprise style). Everything lives in `client/src/styles/global.css` tokens, so no
component markup changed:

- **Colour:** near-black ink `#1e2124` for text and the primary button (the old blue is gone),
  a gray ladder for everything else, and one forest-green accent `#2b5945` used as the small
  marker dot by the wordmark. The pressed primary button turns `#2c6415`.
- **Surfaces:** a white page with `#f7f7f7` cards and no shadows: depth comes from that
  background contrast and 1px hairline dividers between rows.
- **Shape:** 4px radius on controls, 2px on cards (was 8px everywhere).
- **Type:** Inter (self-hosted with `@fontsource-variable/inter`) in place of the reference's
  proprietary Alliance; headings at weight 400 with letter-spacing that tightens as size grows.
- **Editorial details:** uppercase captions for table headers, badges and tags; decimal
  indices (`/0.1`, `/0.2`, …) on dashboard panels and scan sections, as CSS counters whose
  empty alternative text (`content: … / ''`) keeps screen readers from announcing them.
- **Navigation:** the active page is marked by an ink underline instead of a filled pill.

**Where it deliberately departs from the reference (accessibility first):**

- Muted text is `#5e6266`, not the reference's graphite `#767676`, which is only 4.2:1 on the
  `#f7f7f7` cards (AA needs 4.5:1).
- Form control borders are `#8a8d91` (3:1, the WCAG non-text minimum); the reference's
  `#aaaaaa` hairline (2.2:1) is kept only for decorative dividers.
- The reference's error red `#ff4136` is 3.5:1 on white, too light for text; status text uses
  `#b3261e` (6.5:1).
- No silver "atmospheric" headlines: `#aaaaaa` text fails contrast at every size we use.
- Status keeps its colours (green pass, amber warning, red fail) even though the reference
  rations colour to one accent: status is data, and the badges still carry an icon and a word.
  Pass uses the brand's forest green so the palette stays coherent.
- The focus ring is a 2px ink outline (the reference's focused-input style) on every control.

**Why self-host the font:** a Google Fonts link would send every visitor's IP to a third party
and add a second origin to trust; the npm package serves the files from our own origin, split by
`unicode-range`, so a browser downloads only the subsets it needs.

**Alternatives considered:** the system font stack (no download, but the look depends on the
OS); a CSS framework or component library (far more than this needs, and the existing classes
already cover every component).

## 022: A sidebar on wide screens, built only in CSS

**Decision:** From 64rem (1024px) the signed-in header becomes a sticky sidebar; below that it
stays the wrapping top bar. The idea comes from studying a public SEO dashboard
(`sundios/SEO-Dashboard`); no code was copied, as it has no licence. The switch is one media query
on `.app-shell`, so there is a single navigation in the DOM at every width. The active page keeps
decision 021's ink marker, on the leading edge instead of underneath.

**Why:** the pages are data-heavy, so on a wide screen vertical space is worth more than
horizontal, and a sidebar leaves room for more sections without crowding a top bar.

**Alternatives considered:**

- A slide-in drawer on phones: needs open/closed state, focus trapping and an Escape key, and
  hides four short links that already fit in two lines.
- A collapsible sidebar like the reference's: one more control and a saved preference for little
  gain, and with no icons a collapsed sidebar would have nothing to show.
- Adopting the reference's blue, pastel and Tailwind look: it would undo decision 021 and add
  dependencies the existing tokens and classes make unnecessary.

## 023: Summary tiles are computed in the client from existing endpoints

**Decision:** The tiles on the dashboard and the ranking history use data the API already returns.
Ranking figures come from pure functions in `rankStats.ts`. The latest score loads that one scan
and runs the shared `scoreScan`, the same function the scan page uses.

**A check outside the top 10 has no position**, so it is never averaged as 0 (which would look
like an improvement) or as an invented 11. Averages leave it out and say what they cover, and
entering or leaving the top 10 is reported in words, not as a number of places.

**Trade-offs:** the dashboard makes one more request, for the latest completed scan. Only the five
recent scans it already lists are searched, so if all five failed the tile shows no score.

**Alternatives considered:**

- A `/api/stats` endpoint: a new contract and more server code for at most 3 keywords and one
  scan, all of which the client can already read.
- Storing the score on each scan: it would save the extra request, but old scans would need a
  backfill and stored scores would go stale whenever a weight or threshold changes. Worth
  revisiting if a list or trend of scores is needed.

## 024: Winners and losers as one sortable column

**Decision:** The Keywords table has a "Change" column comparing the oldest and newest check in the
last 7, 30 or 90 days, sortable by biggest gain or loss. Each cell says which day it is measured
from, because a keyword added last week has no 90-day history.

**How it sorts:** entering the top 10 ranks above any move inside it and dropping out below, as the
exact number of places is unknown. Keywords without two checks always go last.

**Why the client does it:** each user tracks at most 3 keywords, so it takes at most 3 requests to
the existing history endpoint, and the ranking history page reuses the same cached responses.
With a higher keyword limit this should become one aggregated endpoint.

**Alternatives considered:**

- Separate winners and losers tables, as in the reference dashboard: with 3 keywords they would
  be nearly empty and hide which keywords didn't move.
- A table library: one sortable column needs one comparison function.
- Averaging the start and end of the period: less sensitive to one odd check, but the figure could
  no longer be found in the check history.

## 025: Google updates as a hand-kept list with numbered markers

**Decision:** Google ranking updates are a small typed list in the client. The ranking chart shades
each rollout and numbers it; the names and dates are a list below, with a switch to hide them. The
page says when the list was last checked and that timing alone doesn't prove a cause.

**Dates come from the text of Google's Search Status Dashboard, not its listed start.** Google now
pre-announces some updates and lists them from the announcement: December 2026 core is listed from
24 November but was released on 2 December. Unreleased and Discover-only updates are left out.

**Why numbers instead of names on the chart:** updates can be days apart, and their names would
cover each other, most of all on a phone. The list is also what screen readers get.

**Alternatives considered:**

- Reading Google's public JSON feed at run time: always current, but its start dates are wrong for
  pre-announced updates, and it would add an outbound dependency for a few entries a year.
- A database collection with an admin page: far more than a few entries a year need.

**Cost:** someone has to add new updates. The "last checked" date makes a stale list visible.

## 026: CSV export built in the browser, safe against formula injection

**Decision:** "Download CSV" turns the checks already on the page into a file in the browser, so it
always matches the dates shown and needs no endpoint.

- **Formula injection:** text starting with `=`, `+`, `-` or `@` gets a leading apostrophe, because
  keywords and ranking URLs aren't ours and a spreadsheet would run them. Real numbers are left
  alone. The cost is a visible apostrophe on the rare keyword such as `-moz-appearance`.
- **"Not in top 10"** is an empty position plus an "In top 10" column saying `no`. Text would
  break formulas over the column, and 0 or 11 would skew averages.
- **Times are UTC** in ISO 8601, unlike the page's local times, so files from people in different
  time zones line up. The column header says so.
- **A byte-order mark** makes Excel read the file as UTF-8.

**Alternatives considered:**

- A server export endpoint: useful for exports larger than one response (400 checks), which
  no period button exceeds.
- A CSV library: the escaping needed is a few tested lines.

## 027: Chart dots only where they fit

**Decision:** The ranking chart draws a dot per check only when checks are at least 12px apart on
average. Closer than that, dots cover the line they mark, so only the line is drawn.

- **Exception:** a check with no ranked check on either side always gets its dot. It has no line, so
  it would otherwise vanish from the chart.
- **Spacing, not screen size:** 7 days fit with dots on a desktop but not on a phone, and 90 days fit
  on neither. The spacing covers both cases with one rule.
- **No data is dropped:** the line still goes through every check, and the table lists them all.

**Alternatives considered:**

- Averaging checks per day: a smoother line, but it hides real movement within a day.
- Smaller dots: they still merge at 200 checks on a phone.
- A sideways-scrolling chart: keeps every dot, but hides the overall trend.

## 028: Web pages on Vercel, server on Render (replaced by 029)

**Decision:** Vercel was to serve the React app and forward `/api` to a server on Render, because the
workers for rank checks and reports need a process that stays up. The server was never deployed
there. Using one host turned out to be possible, so decision 029 replaces this one.

## 029: Everything on Vercel, with workers on demand

**Decision:** One Vercel project serves the web pages and the API (`vercel.json`). Vercel runs code
only while a request is handled, so the background workers run on demand (`onDemand.ts`,
`queue/drain.ts`):

- **After a scan or a new keyword**, the job is queued as before. The queue's worker then runs until
  the queue is empty and closes. Vercel's `waitUntil` keeps the process up after the response.
- **Once a day**, Vercel calls `/api/cron/daily`, protected by a secret. It queues due rank checks and
  any report left open, and runs them. The free plan allows one call a day, so the interval is 24 h.
- **Several copies can run at once.** Rate limits are therefore counted in Redis, and a new copy marks
  only scans older than 10 minutes as interrupted (a request ends after 5).

**What didn't change:** the queues, job ids, retries, leases, the transaction and the daily caps. They
already assumed that two workers can meet, so only the worker's lifetime is new. Locally and in
Docker, the server still runs all the time and checks every 6 hours.

**Costs we accept:** a job that outlives its time budget waits in Redis for the next scan, keyword or
daily call. The database must accept connections from any address, because the free plan has no fixed
ones, so its password is the main protection.

**Alternatives considered:**

- A Vercel daemon (a worker that stays on): fewer code changes, but the free plan's memory allowance
  lasts about 17 days a month, and daemons are in beta.
- Running the jobs inside the request without a queue: simpler, but a crash would lose the job, and
  retries and duplicate protection would have to be rebuilt.
- A paid server with Docker Compose: no limits on running time, but a monthly bill.

## 030: A dashboard of charts from our own data

**Decision:** The dashboard shows eight charts built from the user's scans and ranking checks. The
ideas come from the open-source SEO-Dashboard project: scores per site, positions with Google
updates marked, winners and losers, and how measurements relate.

- **One small request for scans.** `GET /api/scans/trends` returns only the plotted numbers of the
  newest 200 completed scans in the period, and says when older ones are left out.
- **Scores are computed when asked for**, with the same shared function as the scan page. A changed
  scoring rule then applies to old scans too, and the two pages can't disagree.
- **Each page counts once** in the cards and the section chart, by its latest scan. Otherwise a page
  scanned ten times would outweigh nine others.
- **Unknown stays unknown.** Entering or leaving the top 10 has no number of places, so it is named
  but gets no bar. A correlation needs at least 5 scans.
- **Colors belong to a site or keyword** and stay the same when others are filtered out. Lines also
  differ in dash pattern.
- **The charts load after the cards**, because the chart library is most of the bundle.

**Left out:** clicks, impressions and click-through rate, which the original shows. They come from
Google Search Console and need a verified site. We don't show made-up numbers in their place.

**Costs we accept:** the server reads full scan results to score them, at most 201 per request.
The chart shows at most four sites at once; the site filter reaches the rest.

**Alternatives considered:**

- Loading every scan in full in the browser: no new endpoint, but one request per scan.
- Storing the score with each scan: faster, but old scores would go stale when a rule changes.
- One chart with two scales, such as score and speed: it suggests a link that depends only on how
  the scales are drawn. Scatter plots show the link itself.

## 031: "Did my fix work?" compares before and after, and may say "can't tell"

**Decision:** A keyword can watch one page. The page is scanned once a day, neighbouring scans are
compared to find edits, and each edit gets a verdict on whether the ranking moved afterwards.

- **Typical position, before and after.** The median of the 14 days before the edit against the 14
  days after it, skipping 3 days in which Google may not have seen the edit yet. Each side needs at
  least 7 days with a check. A median isn't thrown off by one odd day.
- **A move must beat the noise.** It counts only if it is at least 2 places and larger than the
  keyword's normal movement (the width of the middle 80% of days). In simulations, this raised a false
  alarm for 3% of steady, 8% of typical and 12% of jumpy keywords, and noticed 92%, 64% and 35% of
  real gains of 3 places. A missed gain is cheaper than a wrong "it worked".
- **"Can't tell" is an answer.** Days during a Google update or near another edit are left out. If too
  few days remain, the reason is shown instead of a guess.
- **"After", never "because of".** This is a comparison over time, not an experiment. Other keywords
  are shown as context and never change the verdict.
- **Verdicts are worked out on request.** Scans and positions are stored; the verdict isn't, so a new
  Google update or a changed rule also corrects old answers.
- **The demo runs the same rules.** `/demo` feeds invented rankings to the same `judgeHistory`
  function the API uses. It needs no account, no server and no Serper credits, so it can't be abused
  and works while the server is down. Its date is fixed, because with the real one the verdicts would
  change with every new Google update.

**Costs we accept:** a first answer takes at least 10 days after the edit. Google updates are listed by
hand, and days after the last check of that list are not judged. Edits to the body text aren't noticed,
because the scanner doesn't measure it.

**Alternatives considered:**

- Asking Gemini whether the fix worked: it would always sound sure, could differ each time, and
  couldn't be tested.
- A statistical test (such as a t-test or CausalImpact): daily positions depend on the day before, and
  14 whole numbers are few, so a p-value would look more exact than it is. The rule can be explained in
  a sentence.
- Using other keywords as a control group: with at most 3 keywords, one of them moving would decide the
  answer.
- A shared demo account: visitors could change its data, and each keyword would cost Serper credits.
- Canned demo results: simpler, but they could show answers the app would never give.

## 032: "Why are they above me?" lists differences, not reasons

**Decision:** On a keyword's page, a button reads the user's page and the best pages of up to three
sites above it. The answer lists what most of those pages have and the user's page lacks, next to a
table of all of them.

- **Fixed rules over a few facts:** whether the keyword is in the title, main heading, description and
  text, and which types of structured data are used. Something counts as missing only if at least 2
  pages, and more than half of those that could be read, have it. One page's habit isn't a pattern.
- **Differences, never "this is why".** Links from other sites and reputation matter too and aren't
  measured, and the page says so. The number of words is shown but never given as advice, because a
  longer page isn't better by itself.
- **A button, not a daily job.** Other people's sites are visited only when someone wants the answer, at
  most 5 times an hour per user. The addresses come from the daily rank check, so a comparison costs no
  Serper credits.
- **A polite visitor.** The site's `robots.txt` is followed, each page is requested once and no links are
  tested. Only facts about other people's pages are stored, never their text. The user's own page is read
  without asking `robots.txt`, because its rules are for crawlers and the user asked for it to be read.
- **Untrusted from start to finish.** Every request goes through the same SSRF protection as a scan.
  Rules in `robots.txt` are matched piece by piece instead of as regular expressions, because a stranger
  could write one that takes minutes to match.
- **It runs inside the request.** At most four pages are read at the same time, each with its own time
  limit, so a queue would add parts without making the answer arrive sooner.
- **The gaps are worked out when read.** Only the facts are stored, so a changed rule applies to old
  comparisons too. The demo runs the same rule on invented pages.

**Costs we accept:** sites that refuse automated visitors, and pages built with JavaScript, can't be
read; their row says why. The keyword must appear in the same words (ignoring case, accents and a plural
"s"), although search engines understand similar ones. Only the latest comparison is kept.

**Alternatives considered:**

- Asking Gemini why the others rank higher: it would give reasons that nobody can check.
- Comparing every day: more visits to other people's sites, for answers that mostly nobody reads.
- A paid SEO data service, which also knows about links: a better answer, but a monthly cost.
- Running a full scan of each page: it tests up to 25 links per page, on sites that aren't ours.
- The `robots-parser` package: the rules needed fit in one file, and its input comes from strangers.

## 033: The pull request check compares with the live site and only blames the change

**Decision:** A GitHub Action scans the preview and the live version of up to five pages, and keeps one
comment on the pull request with what is new, worse, better and fixed.

- **A comparison, not a score alone.** "Your page scores 70" doesn't say whether this change did it. The
  same checks and score as in the app run on both versions, and only the differences are listed.
- **Problems have fixed names.** "2 images have no alt text" and "4 images have no alt text" are the same
  problem getting worse. Comparing the sentences would report one fixed and one new problem.
- **A preview isn't the live site.** It has another address, often a `noindex` header, and another speed.
  The preview's scan is corrected for these before it is scored, because a check that cries wolf is soon
  ignored. What stays unclear is listed as "not sure".
- **It warns by default.** Blocking a merge is a choice for each team to make.
- **One request policy with a wider setting.** The action uses the app's `safeHttp`, so there is a single
  place that decides what may be reached. Only the action can allow its own machine, never the app.
- **`pull_request`, not `pull_request_target`.** The second one may comment on pull requests from forks,
  but it is dangerous in a workflow that builds their code. Those get the summary page instead.
- **The comment must be ours.** Anyone can copy the hidden marker, so the author is checked as well.
  Failing to comment never fails the check.
- **Packaged into one committed file.** GitHub installs nothing for an action. A test rebuilds the file
  and compares, so it can't fall behind the code. It isn't minified, so it can be read.

**Costs we accept:** a generated file of about 3 MB in the repository. Pages built with JavaScript look
nearly empty, this project's own web app included. The scoring rules now have two users, so a change to
them affects the app and the action.

**Alternatives considered:**

- An endpoint in the hosted app that the action calls: every user would need an account, and the free
  server would do everyone's scans.
- A Docker action: no packaged file, but every run would first build or download an image.
- Installing dependencies while it runs: slower, and what runs could differ from what was tested.
- GitHub's own library (Octokit): four simple requests don't need another dependency.
- Lighthouse CI: measures speed well, but needs a browser and repeated runs, and doesn't check links.
- A repository of its own: tidier for users, but the scanner would have to be published or copied.
