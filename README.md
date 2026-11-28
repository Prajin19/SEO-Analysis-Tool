# SEO Analyzer

A web app that scans a page's on-page SEO, produces a prioritized report, and tracks keyword
rankings over time.

- **Deterministic metrics:** title/meta lengths, heading structure, canonical tags, image alt
  text, broken links and basic page-fetch performance. All of these are computed in code.
- **AI report:** Gemini receives only the computed metrics and returns schema-validated JSON
  with prioritized issues and suggested fixes. A rules-based fallback is used if the AI fails.
- **Rank tracking:** scheduled, idempotent background jobs (BullMQ) query the Serper.dev SERP
  API and store daily ranking history for charting.

> Status: **Milestone 1 (deterministic on-page analyzers).** `analyzePage()` turns HTML into
> schema-validated SEO measurements. Fetching, storage and the API arrive in later milestones.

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

## Design decisions

See [docs/decisions.md](docs/decisions.md). An architecture diagram will be added in Milestone 12.
