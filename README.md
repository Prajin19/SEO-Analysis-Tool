# SEO Analyzer

A web app that scans a page's on-page SEO, produces a prioritized report, and tracks keyword
rankings over time.

- **Deterministic metrics:** title/meta lengths, heading structure, canonical tags, image alt
  text, broken links and basic page-fetch performance. All of these are computed in code.
- **AI report:** Gemini receives only the computed metrics and returns schema-validated JSON
  with prioritized issues and suggested fixes. A rules-based fallback is used if the AI fails.
- **Rank tracking:** scheduled, idempotent background jobs (BullMQ) query the Serper.dev SERP
  API and store daily ranking history for charting.

> Status: **Milestone 3 (scan API with stored history).** An HTTP API runs scans, stores them in
> MongoDB and returns scan history. Authentication, background jobs, AI reports and the web UI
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

Prerequisites: **Node.js 24 LTS** and a free MongoDB Atlas M0 cluster.

```bash
npm install
cp server/.env.example server/.env   # then put your Atlas connection string in it
npm run db:setup -w server            # creates the rankings collection + indexes (safe to re-run)
npm run lint && npm run typecheck && npm test
```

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
npm run dev -w server   # needs server/.env with your Atlas connection string
```

At startup the server connects to MongoDB, creates its indexes, marks any scan left `running`
by a previous crash as failed (`INTERRUPTED`), and listens on `PORT` (default 4000). Ctrl+C
shuts it down gracefully: it stops accepting requests, lets scans in progress finish (up to
45 s), then closes its connections. The connection string is never logged.

| Method | Path                                              | Result                                        |
| ------ | ------------------------------------------------- | --------------------------------------------- |
| GET    | `/api/health`                                     | `200 {"status":"ok","db":"up"}`, or `503`     |
| POST   | `/api/scans` with `{"url": "https://…"}`          | `201` with the scan (`completed` or `failed`) |
| GET    | `/api/scans?limit=20&cursor=<id>&hostname=<host>` | `200 {"items": [...], "nextCursor": …}`       |
| GET    | `/api/scans/:id`                                  | `200` with the full scan, or `404`            |

```bash
curl -X POST http://localhost:4000/api/scans -H "Content-Type: application/json" \
  -d '{"url":"https://example.com"}'
curl http://localhost:4000/api/scans
```

- **Scans run synchronously for now**: `POST` returns when the scan is finished. A scan that
  fails (blocked address, timeout, not HTML, …) is still stored, with `scanStatus: "failed"`
  and a `scanError.code`. A body without an absolute http(s) URL gets `400` and is not stored.
- **Scan status and report status are separate.** `reportStatus` stays `null` until AI reports
  exist.
- Every error response has the shape `{ "error": { "code", "message", "details?" } }`.
- Every scan has an owner (`userId`), which is `null` until authentication exists.
- ⚠️ **Do not deploy this API publicly yet.** It has no authentication or rate limiting, and it
  makes outbound requests to any public URL it's given. Both arrive in the next milestone.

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
