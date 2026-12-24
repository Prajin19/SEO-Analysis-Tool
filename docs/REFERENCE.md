# Reference

Setup, configuration, the API, security and background jobs in detail. For the overview, see the
[README](../README.md); for the reasoning, see the [decision log](decisions.md).

- [Quick start with Docker Compose](#quick-start-with-docker-compose)
- [Getting started (without Docker for the app)](#getting-started-without-docker-for-the-app)
- [Configuration](#configuration)
- [Scripts](#scripts)
- [Running the API](#running-the-api)
- [Running the web app](#running-the-web-app)
- [Security](#security)
- [Reports](#reports)
- [Rank tracking](#rank-tracking)
- [Scanning a page from the command line](#scanning-a-page-from-the-command-line)
- [Checking pull requests](PULL_REQUEST_CHECK.md)

## Quick start with Docker Compose

Runs the whole app (MongoDB replica set, Redis, the API with its workers, and the web app) with
one command. Needs only Docker and a `server/.env` with your secrets:

```bash
cp server/.env.example server/.env   # set JWT_SECRET and SERPER_API_KEY (GEMINI_API_KEY optional)
docker compose up --build            # add -d to run it in the background
```

Then open **http://localhost:8080**. Stop it with `docker compose down` (your data is kept in
Docker volumes) or `docker compose down -v` (deletes the data too).

| Service | What it is                                                                    | Reachable at                       |
| ------- | ----------------------------------------------------------------------------- | ---------------------------------- |
| `web`   | nginx: the built React app, and `/api/*` forwarded to the API (one origin)    | http://localhost:8080 (local only) |
| `api`   | the Express API with the rank-check and report workers                        | only inside Compose                |
| `mongo` | MongoDB 8 as a one-member replica set `rs0` (transactions need a replica set) | only inside Compose                |
| `redis` | Redis 7 with append-only persistence and `noeviction`, as BullMQ requires     | only inside Compose                |

- **Configuration:** Compose reads `server/.env` for secrets, but always overrides the connection
  settings (`MONGODB_URI`, `REDIS_URL`, `APP_ORIGINS=http://localhost:8080`, `TRUST_PROXY=1`,
  `NODE_ENV=development`), so the API uses these containers whatever your `.env` says. The `.env`
  file is never copied into an image (see `.dockerignore`).
- **Start order:** health checks make the API wait for MongoDB (the health check also initiates
  the replica set on first start) and Redis, and nginx wait for the API's `/api/health`.
- **This is a local setup, not a production one.** It runs over plain http with
  `NODE_ENV=development`; production needs HTTPS, `NODE_ENV=production` and a TLS Redis.
- **IPv6:** the Compose network has IPv6 enabled, and image builds use the host network, so the
  app also works on IPv6-only internet connections, where containers otherwise can't reach npm,
  scanned pages, Serper or Gemini.
- Because the database starts empty, nothing calls Serper until you add a keyword.
- **CI** (the `docker` job in `.github/workflows/ci.yml`) builds both images on every push, starts
  the stack with throwaway secrets, and checks `/api/health`, a deep link and the CSRF check
  through nginx.

## Getting started (without Docker for the app)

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

`npm test` needs no external services: MongoDB runs in memory, the client's tests mock the
network with Mock Service Worker, and tests never touch Atlas, Upstash or Serper. Tests that need a real Redis are skipped unless `TEST_REDIS_URL` points at a
**local** Redis (anything else is refused); CI provides one:

```bash
TEST_REDIS_URL=redis://127.0.0.1:6379 npm test            # Git Bash / macOS / Linux
$env:TEST_REDIS_URL = 'redis://127.0.0.1:6379'; npm test   # PowerShell
```

## Configuration

All settings live in `server/.env` (git-ignored; never commit it). `server/.env.example` lists
every variable with guidance. The server refuses to start with a missing or invalid value and
names the variable, without printing its value.

| Variable                    | Needed by              | Value                                                                               |
| --------------------------- | ---------------------- | ----------------------------------------------------------------------------------- |
| `NODE_ENV`                  | everything             | `development`, `test` or `production`                                               |
| `PORT`                      | API server             | default `4000`                                                                      |
| `MONGODB_URI`               | API server, `db:setup` | Atlas connection string                                                             |
| `MONGODB_DB_NAME`           | API server, `db:setup` | database name                                                                       |
| `JWT_SECRET`                | API server only        | random, at least 32 bytes, base64url or hex (generate it: see below)                |
| `APP_ORIGINS`               | API server only        | comma-separated **exact** origins allowed to send state-changing requests           |
| `TRUST_PROXY`               | API server only        | number of reverse proxies in front of the server: `0` locally, `1` behind one proxy |
| `REDIS_URL`                 | API server only        | `redis://localhost:6379` locally; `rediss://…` (TLS) required in production         |
| `SERPER_API_KEY`            | API server only        | your Serper.dev API key                                                             |
| `RANK_CHECK_INTERVAL_HOURS` | API server only        | hours between checks per keyword: `6` (default), `8`, `12` or `24`                  |
| `SERPER_DAILY_CAP`          | API server only        | most Serper calls per UTC day across the whole app, `1`–`10000` (default `50`)      |
| `GEMINI_API_KEY`            | API server, optional   | Gemini API key; leave empty for rules-based reports only                            |
| `GEMINI_MODEL`              | API server only        | Gemini model id (default `gemini-3.5-flash-lite`)                                   |
| `GEMINI_DAILY_CAP`          | API server only        | most Gemini calls per UTC day across the whole app, `1`–`10000` (default `200`)     |
| `CRON_SECRET`               | Vercel only            | at least 32 letters, digits, `-` or `_`; protects the daily call                    |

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
`TRUST_PROXY=1` behind one proxy (on Vercel this is set in code). Never set it higher than the real
number of proxies: clients could then fake their IP. Behind a proxy with `0`, every user would
appear to share the proxy's IP and share a single login limit.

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

| Command                           | What it does                                        |
| --------------------------------- | --------------------------------------------------- |
| `npm run lint`                    | ESLint over the whole repo                          |
| `npm run format` / `format:check` | Prettier write / check                              |
| `npm run typecheck`               | `tsc --noEmit` in every workspace                   |
| `npm test`                        | Vitest in every workspace                           |
| `npm run dev -w server`           | Run the API with auto-reload                        |
| `npm start -w server`             | Run the API                                         |
| `npm run db:setup -w server`      | Idempotent collection/index setup                   |
| `npm run scan -w server -- <url>` | Scan one page and print JSON                        |
| `npm run dev -w client`           | Run the web app on http://localhost:5173            |
| `npm run build -w client`         | Type-check and build the web app into `client/dist` |
| `npm run build -w action`         | Package the GitHub Action into `action/dist`        |
| `docker compose up --build`       | Run the whole app at http://localhost:8080          |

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
   logging `Rank tracking started (every 6 h; N keyword(s) due now)`;
7. starts the report worker and queues any report left unfinished by a previous run, logging
   `Reports started (AI model …, at most N calls a day; N open report(s) queued)` or
   `Reports started (AI disabled (no GEMINI_API_KEY): rules-based reports only; …)`;
8. starts the daily scans of watched pages, logging `Daily page scans started (N linked page(s))`.

Ctrl+C shuts it down gracefully: it stops accepting requests and stops the worker from taking
new jobs, lets scans and rank checks in progress finish (up to 45 s), then closes Redis, the
HTTP client and MongoDB. Pressing Ctrl+C a second time exits immediately. Secrets, the
connection strings and the Serper key are never logged.

| Method | Path                                                      | Session  | Result                                                                            |
| ------ | --------------------------------------------------------- | -------- | --------------------------------------------------------------------------------- |
| GET    | `/api/health`                                             | public   | `200 {"status":"ok","db":"up"}`, or `503`                                         |
| POST   | `/api/auth/register` with `{"email","password"}`          | —        | `201 {"user"}` + session cookie; `409 EMAIL_TAKEN`                                |
| POST   | `/api/auth/login` with `{"email","password"}`             | —        | `200 {"user"}` + session cookie; `401`                                            |
| POST   | `/api/auth/logout` (no body)                              | optional | `204`, cookie cleared                                                             |
| GET    | `/api/auth/me`                                            | required | `200 {"user"}`, or `401`                                                          |
| POST   | `/api/scans` with `{"url": "https://…"}`                  | required | `201` with the scan (`completed` or `failed`)                                     |
| GET    | `/api/scans?limit=20&cursor=<id>&hostname=<host>`         | required | `200 {"items": [...], "nextCursor": …}`                                           |
| GET    | `/api/scans/trends?from=<ISO time>`                       | required | `200 {"items": [...], "truncated": false}`: scores and timings of completed scans |
| GET    | `/api/scans/:id`                                          | required | `200` with the full scan, or `404`                                                |
| POST   | `/api/keywords` with `{"term","targetDomain","country?"}` | required | `201` with the keyword; `409 KEYWORD_EXISTS`; `422 KEYWORD_LIMIT`                 |
| GET    | `/api/keywords`                                           | required | `200 {"items": [...]}`, oldest first                                              |
| DELETE | `/api/keywords/:id`                                       | required | `204`, or `404`                                                                   |
| PUT    | `/api/keywords/:id/page` with `{"url": "https://…"}`      | required | `200` with the keyword; `"url": null` stops watching; `400`, or `404`             |
| GET    | `/api/keywords/:id/rankings?from=<iso>&to=<iso>`          | required | `200 {"items": [...]}`, newest first, or `404`                                    |
| GET    | `/api/keywords/:id/changes`                               | required | `200` with the watched page's changes and verdicts, or `404`                      |
| GET    | `/api/keywords/:id/comparison`                            | required | `200` with the latest comparison and any `obstacle` to a new one, or `404`        |
| POST   | `/api/keywords/:id/comparison` (no body)                  | required | `200` with a new comparison; `409 COMPARISON_NOT_POSSIBLE`; `404`                 |

`user` is `{ "id", "email", "createdAt" }`. Passwords and their hashes are never returned.

**Keywords.** `term` is 1–100 characters. `targetDomain` is a bare hostname such as
`example.com` (no `https://`, path or port; internationalized names in their `xn--…` form).
`country` is an ISO 3166-1 alpha-2 code, default `us` (the United Kingdom is `gb`). A keyword
is `{ "id", "term", "targetDomain", "country", "active", "createdAt", "nextCheckAt",
"lastCheckedAt", "lastPosition", "pageUrl" }`. Each user can track at most **3** keywords; the same term,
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
- **The hostname filter ignores a leading `www.`:** `hostname=example.com` also lists scans of
  `www.example.com`, and the other way round. Other subdomains must be given in full.
- **Scans are private.** Each scan belongs to the user who created it. Lists and details only
  ever show your own scans; someone else's scan id returns `404`.
- **Scan status and report status are separate.** A completed scan comes back with
  `reportStatus: "pending"`; the report is written in the background (see "Reports") and
  `GET /api/scans/:id` then returns it in `report`, with `reportStatus: "completed"`. Failed
  scans have no report (`reportStatus: null`). The history list never includes reports.
- Every error response has the shape `{ "error": { "code", "message", "details?" } }`.

## Running the web app

The web client is a React + Vite single-page app in `client/`. Run the whole app locally in three
terminals:

1. **MongoDB and Redis:** start the Docker containers from "Local MongoDB (replica set) and Redis
   with Docker", and make sure `server/.env` is complete (see "Configuration"), with
   `NODE_ENV=development` and `APP_ORIGINS=http://localhost:5173`.
2. **API:** `npm run dev -w server` (listens on http://localhost:4000).
3. **Web app:** `npm run dev -w client`, then open **http://localhost:5173**.

**One origin, thanks to the dev proxy.** The browser only ever talks to http://localhost:5173:
Vite forwards every `/api/...` request to the API on port 4000. To the browser the API is
same-origin, so:

- the HttpOnly `seo_session` cookie is a first-party cookie, and `SameSite=Lax` just works;
- there is no CORS to configure, and no preflight requests;
- the browser sets `Origin: http://localhost:5173` on every POST and DELETE, the proxy passes it
  through unchanged, and it matches `APP_ORIGINS`, so the CSRF check passes.

The dev server refuses to start on any port other than 5173 (`strictPort`), because another
port wouldn't be in `APP_ORIGINS` and every state-changing request would then be rejected with
`403 CSRF_ORIGIN`.

**In production** the same idea applies: serve the built app (`client/dist`) and `/api` from
**one origin**, either by having the API serve the static files or by a host rule that forwards
`/api/*` to the API service. `APP_ORIGINS` is then that `https://` origin. A separate API
domain would instead need CORS with credentials and `SameSite=None; Secure` cookies.

**How the client works:**

- The navigation is a sidebar from 1024px wide and a wrapping top bar below that. It is CSS only,
  so the markup is the same at every width. See decision 022.
- All API calls go through `client/src/api/` (a lint rule forbids `fetch` elsewhere). Requests use
  `credentials: 'same-origin'` and JSON, responses are validated with the shared Zod schemas,
  and errors become plain-language messages: a 401 sends you to the login page and comes back
  afterwards, a 429 says when to try again, and keyword-limit, duplicate, CSRF and network errors
  each get their own explanation.
- The session is only the cookie. The app asks `GET /api/auth/me` who is logged in and never
  stores a token in `localStorage`.
- Server data is cached with TanStack Query; scan history uses the API's `nextCursor` for "Load
  more", and its hostname filter and the ranking chart's date range live in the URL.
- The Keywords page shows each keyword's ranking change over 7, 30 or 90 days (`?period=`), sortable
  by biggest gain or loss, and the ranking history has the same period buttons. See decision 024.
- **Changes** lists every edit to a watched page, newest first: what changed, the verdict and, when
  there is one to show, a chart of the days compared. The keyword's own chart marks the same edits
  with letters (Google updates have numbers).
- **Why are they above me?** on a keyword's page shows the latest comparison with the pages above, and
  a button for a new one. See [Comparing with the pages above](#comparing-with-the-pages-above) and
  decision 032.
- **`/demo`** shows both features to anyone, logged in or not, with sample data from
  `client/src/features/demo/demoData.ts`. It calls no API for its content, and its "today" is fixed at
  5 November 2026. The verdicts and the list of differences come from the same shared code as the API's. See decisions 031
  and 032.
- Summary tiles head the dashboard (latest scan score, keywords tracked, how many are in the top
  10, average position) and the ranking history (latest, best and average position, and the
  change over the dates shown). Averages cover top-10 checks only. See decision 023.
- The scan page's pass / warning / fail badges come from `evaluateScan` in `shared/`, the same
  rules and recommended ranges the server uses (title 30–60, meta description 70–160 code
  points). Performance is labelled "basic page-fetch performance": it is measured from the server
  and is not Core Web Vitals.
- Each completed scan opens on an **Overview** dashboard (`Details` has the section-by-section
  view; the choice is kept in the URL as `?view=details`):
  - **SEO score, 0–100** from `scoreChecks` in `shared/`. Each section has a fixed weight
    (indexing 20; title and links 15; meta description, headings, canonical, images and
    performance 10 each) and earns all of it for a pass, half for a warning and none for a fail.
    Bands follow Lighthouse: 90+ good, 50–89 needs work, below 50 poor.
  - **Score by section:** a bar chart of points earned against each section's weight, with a
    text summary for screen readers and a "Show as a table" fallback.
  - **What to fix first:** every warning and problem with concrete advice, ordered by section
    weight × severity (a fail counts twice a warning).
  - **Panels** for links (what they point to, and the link-check outcome), image alt-text
    coverage, the heading outline (skipped levels highlighted) and fetch timing against the
    800 ms / 1.8 s thresholds.

  It is computed in the browser from the stored scan, so it needs no extra API call, and the
  dashboard code (with Recharts) loads on demand. See decision 014.

- Below the dashboard, the **Report** panel shows the scan's report. While it is pending, the page
  asks the API again every 2 seconds and shows it as soon as it is stored. It says whether the
  report was written by AI (and which model) or by the rules, and why the rules were used.

- The ranking chart puts position 1 at the top. A check where the domain wasn't in the top 10 is
  never drawn as 0: the line has a gap and a marker sits in a separate "Not in top 10" band. A
  table below the chart lists every check. Dots are left out when they would overlap (long histories,
  small screens), except for a check with no line on either side.
- **Download CSV** on the ranking history exports the checks shown, for the chosen dates. Text that a
  spreadsheet would run as a formula is neutralized. See decision 026.
- Google ranking updates are shaded and numbered on that chart, with their names below it and a
  switch to hide them. The list is maintained by hand in
  `shared/src/algorithmUpdates.ts`. See decision 025.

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
| Choosing a page    | 10 per hour per logged-in user (a separate counter again)          |
| Comparing pages    | 5 per hour per logged-in user (a separate counter again)           |

Reading scans and keywords, deleting keywords, `/me`, logout and health aren't limited. The
counts are kept in the server's memory: they reset on restart and aren't shared if more than
one server process runs.

> ⚠️ **Do not deploy publicly until every security setting is configured:**
>
> - `NODE_ENV=production` (turns on `Secure` cookies).
> - A unique, freshly generated `JWT_SECRET` for production, set in the host's environment
>   settings, not committed.
> - `APP_ORIGINS` listing only your real frontend origin(s), all `https`.
> - `TRUST_PROXY=1` behind one proxy, so rate limits see real client IPs.
> - Atlas Network Access limited to the hosts that need it.
> - `REDIS_URL` set to the Upstash `rediss://` (TLS) URL, and `SERPER_API_KEY`, both in the
>   host's environment settings, not committed.
> - `SERPER_DAILY_CAP` set to what you can afford to spend per day.
>
> Outside Vercel, run a single server process, since rate-limit counts aren't shared between processes.

## Deploying to Vercel

`vercel.json` deploys the web pages and the API as one project (decision 029). Every push to `main`
goes live. In the project's settings, under Environment Variables, set these for **Production**:

| Variable                             | Value                                                                |
| ------------------------------------ | -------------------------------------------------------------------- |
| `APP_ORIGINS`                        | the site's address, e.g. `https://example.vercel.app`                |
| `MONGODB_URI`, `MONGODB_DB_NAME`     | Atlas, with a database name of its own                               |
| `REDIS_URL`                          | a hosted Redis, `rediss://…` (the Marketplace's Upstash integration) |
| `JWT_SECRET`, `CRON_SECRET`          | two different new random values                                      |
| `SERPER_API_KEY`, `SERPER_DAILY_CAP` | your key, and a low cap: everyone who registers shares it            |
| `GEMINI_API_KEY`, `GEMINI_DAILY_CAP` | optional key, and a low cap                                          |

Don't set `NODE_ENV`, `TRUST_PROXY` or `RANK_CHECK_INTERVAL_HOURS`: on Vercel they are always
`production`, 1 and 24. Changed settings apply from the next deployment. If a setting is missing or
wrong, every API call answers 503 `UNAVAILABLE` and the log names the setting, never its value.

In Atlas, Network Access must allow `0.0.0.0/0`, because Vercel's free plan has no fixed addresses.
Use a long random database password and a database user limited to this database.

## Reports

Every completed scan gets a report: a short summary and a prioritized list of fixes, each with
the section, a priority (high, medium, low), what is wrong, why it matters and what to change.

1. **Queued, not inline.** When a scan completes, `reportStatus` becomes `pending` and a BullMQ
   job `report-{scanId}` is queued. The scan request doesn't wait for it. If Redis is unreachable
   at that moment, the report stays `pending` and the next startup queues it.
2. **What Gemini sees.** Only computed data: each section's status, weight and findings, the
   0–100 score from `scoreChecks`, and the page's title, meta description and first H1s
   (truncated, and marked as untrusted text that must never be followed as instructions). Never
   the HTML, and Gemini never sets the score.
3. **What Gemini must return.** JSON with a `summary` and at most 10 items. It is used only if it
   passes the shared Zod schema **and** the grounding rules: items only for sections that warn or
   fail, and at least one item for every failing section. Items are shown high → low.
4. **The rules fallback.** `buildRulesReport` in `shared/` turns the same checks into a report.
   It is used when `GEMINI_API_KEY` is empty (`AI_DISABLED`), the daily cap is reached
   (`AI_DAILY_CAP`), Gemini fails (`AI_ERROR`) or its answer fails validation
   (`AI_INVALID_OUTPUT`), and for a page with no issues (no AI call needed).
5. **Retries.** 3 attempts, 10 s and then 20 s apart, only for temporary Gemini errors (429, 5xx,
   timeouts, network errors). The final attempt stores the rules report instead of failing.
   `reportStatus: "failed"` only happens if the report can't be stored at all (e.g. the
   database is down for all three attempts).
6. **Limits.** The worker runs 1 job at a time and starts at most 1 every 4 s. Every Gemini
   request reserves one unit in `gemini-calls:{yyyy-mm-dd}` (Redis, per UTC day, kept 48 h), capped
   by `GEMINI_DAILY_CAP`.

The key is sent in the `x-goog-api-key` header, never in a URL, and is never logged. Model names
change often (`gemini-2.5-flash` was shut down on 1 December 2026): check Google's model list
and set `GEMINI_MODEL` before deploying. With an unknown model every call is rejected and every
report falls back to the rules.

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
   or superseded attempt can never store a result. The snapshot also keeps the addresses of the
   results above the domain (all of them when it wasn't found); the history API leaves them out. There is at most one snapshot per keyword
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

**Redis usage.** Besides the two queues (`rank-check` and `report`), Redis holds
`gemini-calls:{yyyy-mm-dd}` (the daily Gemini counter), `serp:{runId}` (cached responses),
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

## Watched pages

A keyword can be linked to one page of its domain (`PUT /api/keywords/:id/page`, or "Watched page" on
the keyword's screen). The page is scanned at once and then once per UTC day, so that an edit to it
can be dated and compared with the ranking.

- **Which pages:** the keyword's domain, its `www.` form and its subdomains, as in the rank check.
- **When:** 00:10 UTC and at startup on a server that runs all the time; with the daily call on Vercel.
- **One scan a day.** The BullMQ job id is `page-{userId}-{hash of the address}-{yyyy-mm-dd}`, so
  keywords that share a page, or two server copies, cause one scan. A page already scanned today is
  skipped. A page that fails is tried again the next day. Missed days are never made up.
- **What it costs:** no Serper credits and no Gemini calls: these scans have no written report.
- **What changed:** `GET /api/keywords/:id/changes` compares neighbouring scans of exactly this
  address from the last 90 days. See below.
- **Where they show:** in the scan history and on the dashboard, like any other scan.

### Changes and verdicts

`GET /api/keywords/:id/changes` answers `{ "pageUrl", "firstScanAt", "lastScanAt", "items" }`, newest
change first. Each item has `since` and `seenAt` (the edit was made between these two scans),
`changes` (`{ "field", "from", "to" }`), a `verdict` and `otherKeywords`. The verdict's `kind` is:

| `kind`                                    | Meaning                                                                                                                                  |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `improved`, `worsened`, `no-clear-change` | The typical position `before` and `after` (null = not in the top 10), and the days `compared`. `final` is false while days still come in |
| `measuring`                               | `days` of the `daysNeeded` have been checked since the change                                                                            |
| `cant-tell`                               | The `reason`, such as `google-update`, `other-change` or `too-few-checks`                                                                |

- **Worked out on request, not stored,** by the shared code in `shared/src/changes.ts` and
  `verdict.ts`, put together in `judgeHistory.ts`. An updated list of Google updates or a changed rule then applies to old changes too.
- **`otherKeywords` is context only.** It shows how the user's other keywords moved over the same
  days, leaving out any that watch the same page. It never affects the verdict.
- **Not known:** edits made before `firstScanAt`, and why a position moved. A verdict says what
  happened after a change, not that the change caused it.

## Comparing with the pages above

`POST /api/keywords/:id/comparison` reads the user's page and up to three pages ranking above it, and
lists what most of those have that the user's page lacks. It answers `{ "obstacle", "comparison" }`;
`GET` returns the latest one without visiting any site.

- **Which pages:** the results of the latest rank check, saved with each ranking. The best page of
  each site is used, so a site that ranks twice counts once. No Serper request is made.
- **The user's page** is the one that ranks, or the watched page when the site isn't in the top 10.
- **`obstacle`** says why a comparison can't be made: `not-checked` (no check since the app began to
  save the pages above), `at-the-top`, `nothing-found` or `no-page` (not in the top 10 and no watched
  page). `POST` then answers `409`.
- **What is read:** one request per page, plus the site's `robots.txt`. No links are tested, and only
  facts are stored, never the text (except the title and main heading of the user's own page, to
  quote them): whether the keyword is in the title, main heading, description and
  text, the types of structured data, and the number of words.
- **`robots.txt`** is followed for other people's pages (RFC 9309, as `SEOAnalyzerBot`). A site whose
  file can't be fetched because of a server error or a timeout is left alone.
- **`unreadable`** gives the reason for a page without facts: `not-allowed`, `refused`, `not-a-page`,
  `no-text` (fewer than 20 words, usually a page built with JavaScript) or `unreachable`.
- **`gaps`** needs at least two pages, and more than half of those read, to have something. The number
  of words is never one. Gaps are differences, not reasons for a position.
- **Limit:** 5 comparisons per hour and user. Only the latest one per keyword is kept
  (`comparisons` collection).

## Scanning a page from the command line

```bash
npm run scan -w server -- https://example.com
```

On success it prints the scan result as JSON (exit code 0). On failure it prints one line such as
`Scan failed [BLOCKED_ADDRESS]: …` (exit code 1). With no URL or extra arguments it prints usage
(exit code 2).

**SSRF protection.** The scanner fetches URLs chosen by users, so every request (the page, each
redirect, every link check) goes through `server/src/net/safeHttp.ts`. It allows only public
http(s) addresses on ports 80/443 (a NAT64 address `64:ff9b::…`, as DNS64 returns on IPv6-only
networks, is judged by the IPv4 address inside it: decision 020). It checks the IP that is actually
connected to, which blocks
DNS rebinding, and re-checks every redirect. It also enforces timeouts and a 2 MB page limit. A
lint rule stops scanner code from making network requests any other way. Link checks report only
confirmed 404/410 as broken; other failures are listed as "unverified".

Page performance in the output is **basic page-fetch performance** measured from the server
(TTFB, download time, size). It is not Core Web Vitals.
