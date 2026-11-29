# SEO Analyzer

A web app that scans a page's on-page SEO, produces a prioritized report, and tracks keyword
rankings over time.

- **Deterministic metrics:** title/meta lengths, heading structure, canonical tags, image alt
  text, broken links and basic page-fetch performance. All of these are computed in code.
- **AI report:** Gemini receives only the computed metrics and returns schema-validated JSON
  with prioritized issues and suggested fixes. A rules-based fallback is used if the AI fails.
- **Rank tracking:** scheduled, idempotent background jobs (BullMQ) query the Serper.dev SERP
  API every 6 hours (configurable) and store the ranking history for charting.

> Status: **Milestone 5 (background jobs and rank tracking).** Users track up to 3 keywords;
> a background worker checks each one's Google position once per 6-hour UTC slot through
> Serper.dev and stores the history. Scans still run synchronously. AI reports and the web UI
> arrive in later milestones.

## Tech stack

TypeScript · Node.js 24 · Express · MongoDB Atlas · BullMQ + Redis · React (Vite) · Gemini API ·
Serper.dev · Cheerio / Playwright / Browserbase

## Repository layout

```
shared/   Zod schemas and TypeScript types shared by server and client
server/   API, workers, scanner, scripts, tests
docs/     Decision log
```

## Getting started

Prerequisites: **Node.js 24 LTS**, plus:

- **MongoDB as a replica set:** a free MongoDB Atlas M0 cluster (always a replica set), or the
  local Docker replica set below. Rank results are saved in a transaction, and a plain
  single-node `mongod` doesn't support transactions.
- **Redis** for the job queue: the local Docker container below, or Upstash in production.
- A **Serper.dev API key** for rank checks (one request per check; see "Rank tracking" for
  credits).

```bash
npm install
cp server/.env.example server/.env   # then fill it in: see "Configuration" below
npm run db:setup -w server            # creates the rankings + keywords collections and indexes (safe to re-run)
npm run lint && npm run typecheck && npm test
```

The API server also creates all its indexes at startup, so `db:setup` is optional; it is useful
to inspect or prepare a database.

### Local MongoDB (replica set) and Redis with Docker

Run these from any terminal with Docker running. Both containers listen on `127.0.0.1` only
and are throwaway: `--rm` deletes them, and their data, when they stop.

```bash
# MongoDB 8 as a one-member replica set "rs0"
docker run -d --rm --name seo-mongo -p 127.0.0.1:27017:27017 mongo:8 --replSet rs0 --bind_ip_all
# once, a few seconds after it starts (the result includes "ok: 1"):
docker exec seo-mongo mongosh --quiet --eval "rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: 'localhost:27017' }] })"

# Redis 7
docker run -d --rm --name seo-redis -p 127.0.0.1:6379:6379 redis:7
```

Then, in `server/.env`:

```bash
MONGODB_URI=mongodb://localhost:27017/?replicaSet=rs0
REDIS_URL=redis://localhost:6379
```

Check them with `docker exec seo-mongo mongosh --quiet --eval "rs.status().members[0].stateStr"`
(prints `PRIMARY`) and `docker exec seo-redis redis-cli ping` (prints `PONG`). Stop them with
`docker stop seo-mongo seo-redis`.

### Running the tests

`npm test` needs no external services: MongoDB runs in memory, and tests never touch Atlas,
Upstash or Serper. Tests that need a real Redis are skipped unless `TEST_REDIS_URL` points at a
**local** Redis (anything else is refused); CI provides one:

```bash
TEST_REDIS_URL=redis://127.0.0.1:6379 npm test            # Git Bash / macOS / Linux
$env:TEST_REDIS_URL = 'redis://127.0.0.1:6379'; npm test   # PowerShell
```

## Configuration

All settings live in `server/.env` (git-ignored; never commit it). `server/.env.example` lists
every variable with guidance. The server refuses to start with a missing or invalid value and
names the variable, without printing its value.

| Variable                    | Needed by              | Value                                                                          |
| --------------------------- | ---------------------- | ------------------------------------------------------------------------------ |
| `NODE_ENV`                  | everything             | `development`, `test` or `production`                                          |
| `PORT`                      | API server             | default `4000`                                                                 |
| `MONGODB_URI`               | API server, `db:setup` | Atlas connection string                                                        |
| `MONGODB_DB_NAME`           | API server, `db:setup` | database name                                                                  |
| `JWT_SECRET`                | API server only        | random, at least 32 bytes, base64url or hex (generate it: see below)           |
| `APP_ORIGINS`               | API server only        | comma-separated **exact** origins allowed to send state-changing requests      |
| `TRUST_PROXY`               | API server only        | number of reverse proxies in front of the server: `0` locally, `1` on Render   |
| `REDIS_URL`                 | API server only        | `redis://localhost:6379` locally; `rediss://…` (TLS) required in production    |
| `SERPER_API_KEY`            | API server only        | your Serper.dev API key                                                        |
| `RANK_CHECK_INTERVAL_HOURS` | API server only        | hours between checks per keyword: `6` (default), `8`, `12` or `24`             |
| `SERPER_DAILY_CAP`          | API server only        | most Serper calls per UTC day across the whole app, `1`–`10000` (default `50`) |

`db:setup` and the scan CLI don't need the API-only variables. The API server requires
`REDIS_URL` and `SERPER_API_KEY`: it always runs the rank-check worker. An empty value (as
copied from `.env.example`) counts as missing.

**`JWT_SECRET`** signs login sessions. Generate a fresh one for each environment, never reuse
or share it, and paste it into `server/.env`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Values that decode to fewer than 32 bytes, contain placeholder words such as `secret` or
`change`, or are repeated or patterned are rejected at startup. Changing the secret logs
everyone out.

**`APP_ORIGINS`** lists the browser origins your frontend is served from, as exact
`scheme://host[:port]` values with no path and no wildcard, for example
`APP_ORIGINS=http://localhost:5173` locally or `APP_ORIGINS=https://app.example.com` in
production. Matching is exact: `https://app.example.com` doesn't allow
`https://www.app.example.com` or `http://app.example.com`. In production every origin must use
`https`.

**`TRUST_PROXY`** tells the server how many proxies to trust when it works out a client's IP
(used for per-IP rate limits). Use `TRUST_PROXY=0` for local development (no proxy), and
`TRUST_PROXY=1` on Render (one proxy in front of the app). Never set it higher than the real
number of proxies: clients could then fake their IP. Behind Render with `0`, every user would
appear to share Render's IP and share a single login limit.

**`REDIS_URL`** is the Redis that holds the job queue, the SERP cache and the daily request
counter. Locally, use the Docker container above. In production (Upstash), use the TCP/TLS URL
from the Upstash console: it starts with `rediss://` and contains a password, so keep it out of
the repository. With `NODE_ENV=production`, a plain `redis://` URL is rejected at startup.

**`SERPER_API_KEY`** comes from the serper.dev dashboard. Keep it secret; it is never logged or
included in error messages.

**`RANK_CHECK_INTERVAL_HOURS`** must divide 24 and give at most 4 checks a day, which allows only
6, 8, 12 or 24. Slots start at 00:00 UTC (with 6: 00, 06, 12 and 18 UTC).

**`SERPER_DAILY_CAP`** bounds the number of Serper requests per UTC day, for all users
together (see "Rank tracking").

## Scripts

| Command                           | What it does                      |
| --------------------------------- | --------------------------------- |
| `npm run lint`                    | ESLint over the whole repo        |
| `npm run format` / `format:check` | Prettier write / check            |
| `npm run typecheck`               | `tsc --noEmit` in every workspace |
| `npm test`                        | Vitest in every workspace         |
| `npm run dev -w server`           | Run the API with auto-reload      |
| `npm start -w server`             | Run the API                       |
| `npm run db:setup -w server`      | Idempotent collection/index setup |
| `npm run scan -w server -- <url>` | Scan one page and print JSON      |

## Running the API

```bash
npm run dev -w server   # needs a complete server/.env (see "Configuration")
```

At startup the server:

1. validates its configuration;
2. connects to MongoDB and creates its indexes (scans, users, keywords, rankings);
3. marks any scan left `running` by a previous crash as failed (`INTERRUPTED`);
4. connects to Redis and checks it with PING (if Redis is unreachable it stops here with
   `REDIS_UNAVAILABLE`, before listening);
5. listens on `PORT`;
6. starts the rank-check worker and scheduler, and checks right away for keywords that are due,
   logging `Rank tracking started (every 6 h; N keyword(s) due now)`.

Ctrl+C shuts it down gracefully: it stops accepting requests and stops the worker from taking
new jobs, lets scans and rank checks in progress finish (up to 45 s), then closes Redis, the
HTTP client and MongoDB. Pressing Ctrl+C a second time exits immediately. Secrets, the
connection strings and the Serper key are never logged.

| Method | Path                                                      | Session  | Result                                                            |
| ------ | --------------------------------------------------------- | -------- | ----------------------------------------------------------------- |
| GET    | `/api/health`                                             | public   | `200 {"status":"ok","db":"up"}`, or `503`                         |
| POST   | `/api/auth/register` with `{"email","password"}`          | —        | `201 {"user"}` + session cookie; `409 EMAIL_TAKEN`                |
| POST   | `/api/auth/login` with `{"email","password"}`             | —        | `200 {"user"}` + session cookie; `401`                            |
| POST   | `/api/auth/logout` (no body)                              | optional | `204`, cookie cleared                                             |
| GET    | `/api/auth/me`                                            | required | `200 {"user"}`, or `401`                                          |
| POST   | `/api/scans` with `{"url": "https://…"}`                  | required | `201` with the scan (`completed` or `failed`)                     |
| GET    | `/api/scans?limit=20&cursor=<id>&hostname=<host>`         | required | `200 {"items": [...], "nextCursor": …}`                           |
| GET    | `/api/scans/:id`                                          | required | `200` with the full scan, or `404`                                |
| POST   | `/api/keywords` with `{"term","targetDomain","country?"}` | required | `201` with the keyword; `409 KEYWORD_EXISTS`; `422 KEYWORD_LIMIT` |
| GET    | `/api/keywords`                                           | required | `200 {"items": [...]}`, oldest first                              |
| DELETE | `/api/keywords/:id`                                       | required | `204`, or `404`                                                   |
| GET    | `/api/keywords/:id/rankings?from=<iso>&to=<iso>`          | required | `200 {"items": [...]}`, newest first, or `404`                    |

`user` is `{ "id", "email", "createdAt" }`. Passwords and their hashes are never returned.

**Keywords.** `term` is 1–100 characters. `targetDomain` is a bare hostname such as
`example.com` (no `https://`, path or port; internationalized names in their `xn--…` form).
`country` is an ISO 3166-1 alpha-2 code, default `us` (the United Kingdom is `gb`). A keyword
is `{ "id", "term", "targetDomain", "country", "active", "createdAt", "nextCheckAt",
"lastCheckedAt", "lastPosition" }`. Each user can track at most **3** keywords; the same term,
domain and country (ignoring case and spacing) can't be added twice. Creating a keyword queues
its first check at once. Deleting one stops its checks; its stored history is kept but is no
longer reachable through the API.

**Ranking history** entries are `{ "slotStart", "checkedAt", "position", "url" }`. `position`
is the domain's place among the (up to 10) organic results Serper returns, or `null` when it
isn't among them. A subdomain counts (`blog.example.com` for `example.com`), and a leading
`www.` is ignored. `from` and `to` are optional
ISO 8601 date-times **with a timezone** (`Z` or an offset such as `+05:30`), both inclusive,
applied to `checkedAt`; `from` must not be after `to`. At most the newest 400 entries in the
range are returned.

Trying it with `curl`. State-changing requests need an allowed `Origin` header (see "Security"):

```bash
API=http://localhost:4000; ORIGIN=http://localhost:5173
curl -c jar.txt -X POST $API/api/auth/register -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","password":"a long passphrase"}'
curl -b jar.txt -X POST $API/api/scans -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  -d '{"url":"https://example.com"}'
curl -b jar.txt $API/api/scans
curl -b jar.txt -X POST $API/api/keywords -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  -d '{"term":"best running shoes","targetDomain":"example.com","country":"us"}'   # makes one Serper request
curl -b jar.txt $API/api/keywords
curl -b jar.txt "$API/api/keywords/<id>/rankings"
curl -b jar.txt -c jar.txt -X POST $API/api/auth/logout -H "Origin: $ORIGIN"
```

(`jar.txt` holds the session cookie; delete it afterwards. Over plain `http://localhost` the
cookie only works with `NODE_ENV=development`, because otherwise it's marked `Secure`. On
Windows, run these in Git Bash: in Windows PowerShell, `curl` is a different command.)

- **Scans run synchronously**: `POST` returns when the scan is finished. A scan that
  fails (blocked address, timeout, not HTML, …) is still stored, with `scanStatus: "failed"`
  and a `scanError.code`. A body without an absolute http(s) URL gets `400` and is not stored.
- **Scans are private.** Each scan belongs to the user who created it. Lists and details only
  ever show your own scans; someone else's scan id returns `404`.
- **Scan status and report status are separate.** `reportStatus` stays `null` until AI reports
  exist.
- Every error response has the shape `{ "error": { "code", "message", "details?" } }`.

## Security

**Passwords.** 8 to 72 bytes in UTF-8 (bcrypt uses at most 72 bytes, so longer passwords are
rejected rather than silently cut). They are stored only as bcrypt hashes (cost 12). Failed
logins return the same `401 INVALID_CREDENTIALS` whether the email exists or not, and take the
same time.

**Sessions.** Logging in or registering sets one cookie, `seo_session`, holding a signed JWT
(HS256) that identifies the user and expires after **7 days**:
`HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`.

- `HttpOnly`: page scripts can't read it.
- `Secure`: sent over HTTPS only. It's left out only when `NODE_ENV=development`, so it works
  on `http://localhost`.
- `SameSite=Lax`: browsers don't send it with cross-site form posts.

The token is never in a response body. Every protected request re-checks the signature, the
expiry, and that the user still exists; a deleted user's session stops working immediately.
Logout clears the cookie, but sessions are stateless: a token copied before logout stays valid
until it expires.

**CSRF.** Every state-changing request (POST, PUT, PATCH, DELETE, including login and logout)
must come from an origin in `APP_ORIGINS`:

- The `Origin` header must match exactly. If it's present but not allowed, the request is
  rejected (`403 CSRF_ORIGIN`); `Referer` is then not consulted.
- Only when `Origin` is absent is the origin of `Referer` checked instead. If both are missing,
  the request is rejected.
- A request with a body must send `Content-Type: application/json`; anything else gets
  `415 UNSUPPORTED_MEDIA_TYPE`. A body-less request such as logout is fine, but still needs an
  allowed origin.

**Rate limits** (`429 RATE_LIMITED`, with `Retry-After` and standard `RateLimit` headers):

| What               | Limit                                                              |
| ------------------ | ------------------------------------------------------------------ |
| Login and register | 10 attempts per 15 minutes per client IP, shared by both endpoints |
| Creating scans     | 10 per hour per logged-in user                                     |
| Creating keywords  | 10 per hour per logged-in user (a separate counter from scans)     |

Reading scans and keywords, deleting keywords, `/me`, logout and health aren't limited. The
counts are kept in the server's memory: they reset on restart and aren't shared if more than
one server process runs.

> ⚠️ **Do not deploy publicly until every security setting is configured:**
>
> - `NODE_ENV=production` (turns on `Secure` cookies).
> - A unique, freshly generated `JWT_SECRET` for production, set in the host's environment
>   settings, not committed.
> - `APP_ORIGINS` listing only your real frontend origin(s), all `https`.
> - `TRUST_PROXY=1` on Render (one proxy), so rate limits see real client IPs.
> - Atlas Network Access limited to the hosts that need it.
> - `REDIS_URL` set to the Upstash `rediss://` (TLS) URL, and `SERPER_API_KEY`, both in the
>   host's environment settings, not committed.
> - `SERPER_DAILY_CAP` set to what you can afford to spend per day.
>
> Run a single server process, since rate-limit counts aren't shared between processes.

## Rank tracking

**What happens to a keyword:**

1. **Scheduling.** Each keyword is checked once per UTC slot: every 6 hours by default, at 00,
   06, 12 and 18 UTC. A BullMQ job scheduler ticks 5 minutes after each slot boundary, and the
   server also ticks once at startup. A tick enqueues one `rank` job per keyword that is due.
   A new keyword gets its job straight away. Slots missed while the server was down are skipped,
   never backfilled: the next tick checks the current slot once.
2. **One job per slot.** Every job has a fixed id per keyword and slot
   (`rank-{keywordId}-{yyyy-mm-ddTHH}`), so enqueuing the same slot again adds nothing.
   Completed jobs are kept for 2 × the interval for that reason; failed jobs for 7 days.
3. **The check.** The worker takes a lease on the keyword in MongoDB (so only one attempt
   works on it), asks Serper.dev for the top 10 results (`num=10`), and finds the
   domain's position. Responses are cached in Redis for 2 × the interval, so a retry reuses
   them instead of paying again. A retry that runs after its slot has ended may only finish
   from that cache; without one it is skipped, with no Serper call.
4. **Saving.** The snapshot and the keyword's "last checked" fields are saved together in one
   MongoDB transaction, and only by the attempt that currently holds a live lease, so a stale
   or superseded attempt can never store a result. There is at most one snapshot per keyword
   per slot. The keyword's next check is the next slot boundary.

**Retries.** Each job gets 3 attempts in total, 30 s and then 60 s apart. Temporary problems are
retried: Serper rate limits (429), 5xx errors and timeouts (10 s), network errors, and database
errors. Problems that retrying can't fix fail the job at once: an invalid API key (401/403), no
Serper credits left, other rejected requests, and malformed responses. The worker runs 2 jobs
at a time and starts at most 1 job every 2 seconds.

**Credits and the daily cap.** Every attempted Serper request reserves **one unit** against the
app's own daily cap: before each request, a Redis counter for the UTC day is checked and
increased. Once it reaches `SERPER_DAILY_CAP` (default 50), further checks that day are
**skipped**, not retried or queued for later. A request that fails still counts, so the cap is a
firm upper limit on requests. A cached response makes no request and reserves nothing.

With the default 6-hour interval, one keyword has 4 scheduled checks a day. Retries may generate
additional requests.

How many **Serper credits** those requests actually use depends on Serper's billing rules (for
example, whether failed requests are charged, or what `num=10` costs on your plan). The app
doesn't track that; check your usage in the Serper dashboard.

> ⚠️ **Known limitation:** the cap is shared by all users. Each user can track at most 3
> keywords and create 10 per hour, but deleting and re-creating keywords triggers new checks, so
> a single user can still use up the whole day's cap for everyone. The cap protects your Serper
> balance, not fairness between users.

**Restarts.** Shutting down waits up to 45 s for running checks. A check cut off at that deadline
is picked up again by the next server's stalled-job check (about 30–60 s after it starts) and
completed once.

**Redis usage.** Besides the queue, Redis holds `serp:{runId}` (cached responses),
`serp-lock:{runId}` (so only one caller asks Serper for a run) and `serper-credits:{yyyy-mm-dd}`
(the daily counter, kept for 48 h). BullMQ also sends commands while idle (polling every 30 s,
stalled-job checks, the scheduler). A rough estimate is several thousand commands a day even
with nothing to do, but it is **unverified and not guaranteed**: measure it on your Upstash
dashboard and compare it with your plan's command limit before deploying.

### Manual check (local MongoDB + local Redis + real Serper)

This makes about 2–3 real Serper requests (they use credits as Serper bills them), but nothing
else leaves your machine. Fill in the results as you go.

**Setup.**

1. Start the two containers from "Local MongoDB (replica set) and Redis with Docker".
2. In `server/.env`: `NODE_ENV=development`, `MONGODB_URI=mongodb://localhost:27017/?replicaSet=rs0`,
   `REDIS_URL=redis://localhost:6379`, your real `SERPER_API_KEY`, a generated `JWT_SECRET` and
   `APP_ORIGINS=http://localhost:5173`. Keep the defaults for the interval and the cap.
3. In Git Bash: `API=http://localhost:4000; ORIGIN=http://localhost:5173`.

| #   | Step                                                                                                                                               | Expected                                                                                                                                                            | Result                                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `npm start -w server` (not `dev`, so Ctrl+C goes straight to the server and not through a file watcher)                                            | Logs `Rank tracking started (every 6 h; 0 keyword(s) due now)` and `API listening on http://localhost:4000 …`                                                       | PASS: local MongoDB replica set and indexes; Redis connection and ranking scheduler startup; backend startup and `/api/health`                |
| 2   | Register: the `register` command from the `curl` examples above                                                                                    | `201`; `jar.txt` holds the session                                                                                                                                  | PASS: registration and login; CSRF Origin validation                                                                                          |
| 3   | Create a keyword for a site that ranks for it: the `POST /api/keywords` command above                                                              | `201` with the keyword; within a few seconds the server logs `Rank job rank-<id>-<slot>: completed (position N)` or `(position not found)`                          | PASS: authenticated keyword creation and listing; real Serper request; BullMQ background job completed; position 2 (ChatGPT / openai.com, US) |
| 4   | `curl -b jar.txt "$API/api/keywords/<id>/rankings"`                                                                                                | Exactly 1 entry                                                                                                                                                     | PASS: ranking history persisted and returned by the API                                                                                       |
| 5   | `docker exec seo-redis redis-cli get serper-credits:$(date -u +%F)`                                                                                | `1`                                                                                                                                                                 | PASS: Redis daily Serper counter was 1 after one real request; TTL was approximately 48 hours                                                 |
| 6   | Same slot again: stop the server (Ctrl+C) and start it again                                                                                       | Logs `0 keyword(s) due now`; step 4 still shows 1 entry and step 5 still `1`                                                                                        | PASS: restarting the backend in the same six-hour slot left the counter at 1 and ranking history at exactly one snapshot                      |
| 7   | Post the same keyword again                                                                                                                        | `409 KEYWORD_EXISTS`; no new job, entry or Serper request                                                                                                           | PASS: duplicate keyword creation returned HTTP 409 KEYWORD_EXISTS without another Serper request                                              |
| 8   | Graceful shutdown: press Ctrl+C once                                                                                                               | Logs `SIGINT received: shutting down (waiting for scans and rank jobs in progress)...` then `Shutdown complete`, no errors                                          | PASS: process exited on Ctrl+C (explicit graceful-shutdown log lines not captured)                                                            |
| 9   | Optional, restart mid-job: create a second keyword and press Ctrl+C twice right away (the check takes about a second), then start the server again | Within about 2 minutes the second keyword has exactly 1 entry; the counter is `2`, or `3` if the first attempt had already called Serper without caching the answer |                                                                                                                                               |
| 10  | Clean up: delete the keywords (`curl -b jar.txt -X DELETE "$API/api/keywords/<id>" -H "Origin: $ORIGIN"`), then `docker stop seo-mongo seo-redis`  | `204` for each; the containers and their data are gone                                                                                                              |                                                                                                                                               |

Notes: \_\_\_

## Scanning a page from the command line

```bash
npm run scan -w server -- https://example.com
```

On success it prints the scan result as JSON (exit code 0). On failure it prints one line such as
`Scan failed [BLOCKED_ADDRESS]: …` (exit code 1). With no URL or extra arguments it prints usage
(exit code 2).

**SSRF protection.** The scanner fetches URLs chosen by users, so every request (the page, each
redirect, every link check) goes through `server/src/net/safeHttp.ts`. It allows only public
http(s) addresses on ports 80/443. It checks the IP that is actually connected to, which blocks
DNS rebinding, and re-checks every redirect. It also enforces timeouts and a 2 MB page limit. A
lint rule stops scanner code from making network requests any other way. Link checks report only
confirmed 404/410 as broken; other failures are listed as "unverified".

Page performance in the output is **basic page-fetch performance** measured from the server
(TTFB, download time, size). It is not Core Web Vitals.

## Design decisions

See [docs/decisions.md](docs/decisions.md). An architecture diagram will be added in Milestone 12.
