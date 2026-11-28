# SEO Analyzer

A web app that scans a page's on-page SEO, produces a prioritized report, and tracks keyword
rankings over time.

- **Deterministic metrics:** title/meta lengths, heading structure, canonical tags, image alt
  text, broken links and basic page-fetch performance. All of these are computed in code.
- **AI report:** Gemini receives only the computed metrics and returns schema-validated JSON
  with prioritized issues and suggested fixes. A rules-based fallback is used if the AI fails.
- **Rank tracking:** scheduled, idempotent background jobs (BullMQ) query the Serper.dev SERP
  API and store daily ranking history for charting.

> Status: **Milestone 4 (authentication and security).** Users register and log in; each user's
> scans are private to them. Sessions use an httpOnly cookie, state-changing requests are
> protected against CSRF, and login and scan creation are rate-limited. Background jobs, AI
> reports and the web UI arrive in later milestones.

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

Prerequisites: **Node.js 24 LTS** and a free MongoDB Atlas M0 cluster.

```bash
npm install
cp server/.env.example server/.env   # then fill it in: see "Configuration" below
npm run db:setup -w server            # creates the rankings collection + indexes (safe to re-run)
npm run lint && npm run typecheck && npm test
```

## Configuration

All settings live in `server/.env` (git-ignored; never commit it). `server/.env.example` lists
every variable with guidance. The server refuses to start with a missing or invalid value and
names the variable, without printing its value.

| Variable          | Needed by              | Value                                                                        |
| ----------------- | ---------------------- | ---------------------------------------------------------------------------- |
| `NODE_ENV`        | everything             | `development`, `test` or `production`                                        |
| `PORT`            | API server             | default `4000`                                                               |
| `MONGODB_URI`     | API server, `db:setup` | Atlas connection string                                                      |
| `MONGODB_DB_NAME` | API server, `db:setup` | database name                                                                |
| `JWT_SECRET`      | API server only        | random, at least 32 bytes, base64url or hex (generate it: see below)         |
| `APP_ORIGINS`     | API server only        | comma-separated **exact** origins allowed to send state-changing requests    |
| `TRUST_PROXY`     | API server only        | number of reverse proxies in front of the server: `0` locally, `1` on Render |

`db:setup` and the scan CLI don't need the three API-only variables.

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

At startup the server validates its configuration, connects to MongoDB, creates its indexes
(scans, and the unique email index for users), marks any scan left `running` by a previous
crash as failed (`INTERRUPTED`), and listens on `PORT`. Ctrl+C shuts it down gracefully: it
stops accepting requests, lets scans in progress finish (up to 45 s), then closes its
connections. Secrets and the connection string are never logged.

| Method | Path                                              | Session  | Result                                             |
| ------ | ------------------------------------------------- | -------- | -------------------------------------------------- |
| GET    | `/api/health`                                     | public   | `200 {"status":"ok","db":"up"}`, or `503`          |
| POST   | `/api/auth/register` with `{"email","password"}`  | —        | `201 {"user"}` + session cookie; `409 EMAIL_TAKEN` |
| POST   | `/api/auth/login` with `{"email","password"}`     | —        | `200 {"user"}` + session cookie; `401`             |
| POST   | `/api/auth/logout` (no body)                      | optional | `204`, cookie cleared                              |
| GET    | `/api/auth/me`                                    | required | `200 {"user"}`, or `401`                           |
| POST   | `/api/scans` with `{"url": "https://…"}`          | required | `201` with the scan (`completed` or `failed`)      |
| GET    | `/api/scans?limit=20&cursor=<id>&hostname=<host>` | required | `200 {"items": [...], "nextCursor": …}`            |
| GET    | `/api/scans/:id`                                  | required | `200` with the full scan, or `404`                 |

`user` is `{ "id", "email", "createdAt" }`. Passwords and their hashes are never returned.

Trying it with `curl`. State-changing requests need an allowed `Origin` header (see "Security"):

```bash
API=http://localhost:4000; ORIGIN=http://localhost:5173
curl -c jar.txt -X POST $API/api/auth/register -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","password":"a long passphrase"}'
curl -b jar.txt -X POST $API/api/scans -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  -d '{"url":"https://example.com"}'
curl -b jar.txt $API/api/scans
curl -b jar.txt -c jar.txt -X POST $API/api/auth/logout -H "Origin: $ORIGIN"
```

(`jar.txt` holds the session cookie; delete it afterwards.)

- **Scans run synchronously for now**: `POST` returns when the scan is finished. A scan that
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

Reading scans, `/me`, logout and health aren't limited. The counts are kept in the server's
memory: they reset on restart and aren't shared if more than one server process runs.

> ⚠️ **Do not deploy publicly until every security setting is configured:**
>
> - `NODE_ENV=production` (turns on `Secure` cookies).
> - A unique, freshly generated `JWT_SECRET` for production, set in the host's environment
>   settings, not committed.
> - `APP_ORIGINS` listing only your real frontend origin(s), all `https`.
> - `TRUST_PROXY=1` on Render (one proxy), so rate limits see real client IPs.
> - Atlas Network Access limited to the hosts that need it.
>
> Run a single server process, since rate-limit counts aren't shared between processes.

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
