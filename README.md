# SEO Analyzer

A web app that scans a page's on-page SEO, produces a prioritized report, and tracks keyword
rankings over time.

- **Deterministic metrics:** title/meta lengths, heading structure, canonical tags, image alt
  text, broken links and basic page-fetch performance. All of these are computed in code.
- **AI report:** Gemini receives only the computed metrics and returns schema-validated JSON
  with prioritized issues and suggested fixes. A rules-based fallback is used if the AI fails.
- **Rank tracking:** scheduled, idempotent background jobs (BullMQ) query the Serper.dev SERP
  API and store daily ranking history for charting.

> Status: **Milestone 2 (safe fetching and command-line scans).** A page can be scanned end to
> end from the command line: safe fetch → SEO measurements → broken-link check. Storage, the
> API and the web UI arrive in later milestones.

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
| `npm run dev -w server`           | Run the server with auto-reload   |
| `npm run db:setup -w server`      | Idempotent collection/index setup |
| `npm run scan -w server -- <url>` | Scan one page and print JSON      |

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
