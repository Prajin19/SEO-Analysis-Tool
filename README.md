<p align="center">
  <img src="docs/assets/hero.svg" width="100%" alt="SEO Analyzer. A search box types “what is holding this page back in search?” and the results appear: a page scored 70 out of 100, its first fix, and a keyword climbing from position 9 to 2." />
</p>

<p align="center">
  <b>All</b> &nbsp;·&nbsp;
  <a href="#features">Features</a> &nbsp;·&nbsp;
  <a href="#how-it-works">How it works</a> &nbsp;·&nbsp;
  <a href="#what-makes-it-stand-out">Why it stands out</a> &nbsp;·&nbsp;
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#user-guide">User guide</a> &nbsp;·&nbsp;
  <a href="#testing-and-quality">Testing</a> &nbsp;·&nbsp;
  <a href="#people-also-ask">People also ask</a>
</p>

<p align="center">
  <a href="https://github.com/Prajin19/SEO-Analysis-Tool/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/Prajin19/SEO-Analysis-Tool/actions/workflows/ci.yml/badge.svg" /></a>
</p>

<p align="center">
  <b><a href="https://prajin19-seo-analyzer.vercel.app">Open the live app</a></b> &nbsp;·&nbsp;
  <b><a href="https://prajin19-seo-analyzer.vercel.app/demo">See the demo</a></b> (sample data, no account needed)
</p>

<sub>1,596 tests, 33 documented design decisions and 1 command to run it</sub>

> **Featured snippet**
>
> **SEO Analyzer** is a full-stack web app that scans a web page, scores its on-page SEO from 0 to
> 100, tells you what to fix first, tracks where your site ranks on Google, shows what the
> pages above yours have that it doesn't, and tells you whether the ranking moved after you changed it.
> It also checks pull requests, before a mistake goes live.
> Every number is computed in code. AI is only allowed to explain the numbers, and its answer is
> checked before anyone sees it.

**Built with** TypeScript · React 19 · Node.js 24 · Express 5 · MongoDB · Redis + BullMQ · Zod · Gemini ·
Serper.dev · Docker · GitHub Actions

![The app in use: a URL is typed and scanned, the score and the fix list appear, then the report, the keywords and a ranking chart](docs/assets/demo.gif)

<sub>A recording of the real web app. All screenshots here use demo data for example.com; its score, fix
list and report were produced by the app's own scoring code.</sub>

---

## Features

![Search: what can it do?](docs/assets/q-features.svg)

<sub>seo-analyzer › changes</sub>

### Did my fix work?

You rewrite a title, and two weeks later the page ranks higher. Was it the title, a Google update, or
just the usual ups and downs? The app scans a watched page once a day, notices each edit, and compares
the keyword's typical position in the 14 days before it with the 14 days after. **When something else
could explain the move, the verdict is "can't tell", with the reason.**

![The demo page: a ranking chart with two edits marked A and B, and two shaded Google updates](docs/assets/verdict-chart.png)

![A verdict: the title changed and two broken links were fixed, and the typical position went from 8 to 5 while two other keywords stayed where they were](docs/assets/verdict-card.png)

[Try it without an account](https://prajin19-seo-analyzer.vercel.app/demo). The shop is made up; the
Google updates are real, and the verdicts come from the same code the app uses.

<sub>seo-analyzer › keywords › why-above</sub>

### Why are they above me?

Press a button, and the app reads your page and the best pages of up to three sites above it. It lists
what most of them have and yours doesn't: the keyword in the main heading, say, or structured data.
**These are differences, not proven reasons**, and the page says so: links from other sites and
reputation matter too, and it can't measure them.

![Comparison from the demo: two of the two pages that could be read have the keyword in their main heading, while yours says “Welcome”. A table shows all four pages side by side, one of them not read because its site asks automated visitors to stay away.](docs/assets/comparison.png)

It is a polite visitor. It follows each site's `robots.txt`, requests each page once, and keeps only
facts about other people's pages, never their text.

<sub>seo-analyzer › pull requests</sub>

### Does this change hurt our SEO?

The same scanner also runs as a **GitHub Action**. It compares the changed version of a site with the
live one, and comments on the pull request **only what the change itself breaks or fixes**. From a test
with two small sample sites:

> **SEO check: 3 new problems, 1 fixed**
>
> | Page       | Live | This change |
> | ---------- | ---- | ----------- |
> | `/pricing` | 80   | **70**      |
>
> - **New:** The page has no H1 heading. _Fix:_ Add one &lt;h1&gt; that states the main topic of the page.
> - **Worse:** 2 of 2 images have no alt attribute. Before: 1 of 1 image has no alt attribute.
> - **Fixed:** 2 links are broken (404 or 410).

<sub>Shortened: the full comment also lists the links and the other fixes.</sub>

The hard part is not raising false alarms. A preview has another address, another speed and often a
header that hides it from search engines, and none of that is the author's mistake.
[Add it to your repository](docs/PULL_REQUEST_CHECK.md)

<sub>seo-analyzer › scans › overview</sub>

### A score you can trace back to its causes

Eight checks (indexing, title, links, meta description, headings, canonical link, images, fetch speed)
each carry a fixed weight, and the weights add up to 100. A pass earns all of it, a warning half, a
failure none. The list of fixes is sorted by weight and severity, so the first item is the one most
worth your time.

![Scan overview: a score of 70 out of 100 and a bar chart of points earned in each section](docs/assets/scan-overview.png)

<sub>seo-analyzer › scans › panels</sub>

### The evidence behind every warning

Which links are broken, which images have no alt text, where the heading outline skips a level, and
where the loading time went. Only a confirmed 404 or 410 counts as a broken link. Anything else is
listed as "couldn't verify", so a slow site is never reported as a broken one.

![Panels for links, images, heading outline and fetch timing](docs/assets/scan-panels.png)

<sub>seo-analyzer › scans › report</sub>

### A written report that is always there

A background worker turns each scan into a summary and a prioritized to-do list. With a Gemini key, AI
writes it. Without one, or whenever the AI fails, is over its daily cap or gives an answer that doesn't
match the findings, a rules-based report takes its place. The page always says which one you're reading.

![A rules-based report with prioritized fixes](docs/assets/scan-report.png)

<sub>seo-analyzer › keywords › trail-running-shoes</sub>

### Ranking history with the context to read it

Each keyword's Google position is charted over 7, 30 or 90 days. Google's own algorithm updates are
shaded on the chart, so you can see whether a drop lines up with one. "Not in the top 10" gets its own
band and is never drawn as a zero.

![Ranking history with summary tiles, a position chart and shaded Google updates](docs/assets/rank-history.png)

<sub>seo-analyzer › more results</sub>

| Feature                  | What it does                                                                      |
| ------------------------ | --------------------------------------------------------------------------------- |
| **Dashboard**            | Eight charts of scores, rankings, problems and speed, filtered by site and period |
| **Winners and losers**   | A sortable Change column shows which keywords moved most over 7, 30 or 90 days    |
| **CSV export**           | Downloads the history on screen, with spreadsheet formula injection neutralized   |
| **Scan history**         | Every scan you've run, filtered by website and loaded page by page                |
| **Details view**         | All eight sections with the raw measurements behind each verdict                  |
| **Private accounts**     | Each user sees only their own scans and keywords                                  |
| **Accessible by design** | Status is never shown by color alone, and every chart has a text summary          |

<details>
<summary><b>More screenshots:</b> dashboard, keywords, details, scan history</summary>
<br />

**Dashboard**

Sample data. Dashed lines and shading mark when Google was rolling out a ranking update.

![Dashboard with summary cards, the score of each site over time and keyword positions](docs/assets/dashboard.png)

![Winners and losers, health by section, page loading time and scatter plots](docs/assets/dashboard-charts.png)

**Keywords, with the change over 30 days**

![Keywords table with positions, changes and check times](docs/assets/keywords.png)

**Details view**

![Section-by-section details with pass and warning badges](docs/assets/scan-details.png)

**Scan history**

![List of scans with their status](docs/assets/scan-history.png)

</details>

<details>
<summary><b>On a phone</b></summary>
<br />

<p align="center">
  <img src="docs/assets/m-dashboard.png" width="31%" alt="Dashboard on a phone" />
  <img src="docs/assets/m-scan.png" width="31%" alt="Score and section chart on a phone" />
  <img src="docs/assets/m-rank.png" width="31%" alt="Ranking chart on a phone" />
</p>

</details>

---

## How it works

![Search: how does it work under the hood?](docs/assets/q-how.svg)

A search engine crawls, indexes and ranks. So does a scan, with one more step: it explains itself.

![Four steps. Crawl: fetch the page safely. Index: measure it. Rank: score it and order the fixes. Explain: write the report.](docs/assets/pipeline.svg)

### Architecture

![The browser talks to nginx, which forwards API calls to one Node.js process holding the Express API, a rank worker and a report worker. They use MongoDB and Redis, and call the scanned website, Serper.dev and Gemini.](docs/assets/architecture.svg)

The API and both workers share one process to keep hosting simple. They already talk through a queue, so
they can be split later. Browser and server use the same Zod schemas and the same scoring code from
`shared/`, so they can't disagree about what a scan contains or what it scored.

### A rank check, step by step

The hard part of a scheduled job isn't running it. It's never running it twice, even when a server
crashes halfway or two attempts overlap.

![Attempt A takes the lease and asks Serper, then stalls. Attempt B takes the lease with a new token, reuses the cached answer and saves it. When attempt A wakes up, its token is no longer valid and it saves nothing: one row for the slot.](docs/assets/rank-check.svg)

Every job has a fixed id per keyword and slot, so the scheduler can't queue the same check twice either.
If the cached answer has expired by the time a late retry runs, the retry stops without paying again.

### How AI answers are kept honest

![The checks and score go to Gemini. Its answer must pass a schema gate and a findings gate to become the AI report. Any failure leads to the rules-based report.](docs/assets/ai-check.svg)

"Matches the findings" means the AI may only write about sections that really have a problem, and can't
leave out one that failed.

<details>
<summary><b>Data model</b></summary>

```mermaid
erDiagram
    USERS ||--o{ SCANS : runs
    USERS ||--o{ KEYWORDS : tracks
    KEYWORDS ||--o{ RANKINGS : "one per slot"
    KEYWORDS ||--o| COMPARISONS : "latest only"
    USERS {
        string email UK
        string passwordHash
    }
    SCANS {
        string url
        string scanStatus
        object result "all measurements"
        string reportStatus
        object report "AI or rules"
    }
    KEYWORDS {
        string term
        string targetDomain
        string country
        string pageUrl "watched page, or null"
        date nextCheckAt
        string claimToken "current lease"
    }
    RANKINGS {
        string runId UK "keyword + slot"
        int position "null = not in top 10"
        array pagesAbove "address and position"
        date checkedAt
    }
    COMPARISONS {
        object yours "facts, title, main heading"
        array others "facts only, or why not read"
        date comparedAt
    }
```

</details>

<details>
<summary><b>Project layout</b></summary>

```text
shared/   Zod schemas, checks and scoring, used by browser and server
server/   API, workers, scanner, tests    routes → controllers → services → models
client/   React app and its tests
action/   GitHub Action for pull requests (action.yml), and its tests
docker/   nginx configuration
docs/     Reference, local setup guide and decision log
```

</details>

---

## What makes it stand out

![Search: why is this different from other SEO tools?](docs/assets/q-standout.svg)

|   #   | Result                                      | Why it matters                                                                                                                                                                                                                                                                                 |
| :---: | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **AI explains, code decides**               | The score is deterministic: the same measurements always give the same number. AI answers are validated twice, and the app is fully usable without AI.                                                                                                                                         |
| **2** | **Safe to point at any URL**                | Fetching addresses chosen by strangers invites [SSRF attacks](https://owasp.org/www-community/attacks/Server_Side_Request_Forgery). The IP is checked at the moment of connecting, which defeats DNS rebinding, and again on every redirect. A lint rule stops scanner code from bypassing it. |
| **3** | **One result per slot, even after a crash** | Fixed job ids, leases with fencing tokens, and a single transaction mean retries and restarts can't store a duplicate.                                                                                                                                                                         |
| **4** | **A bill that can't run away**              | Paid calls go through a cache, a lock that lets one caller through, and an atomic daily cap.                                                                                                                                                                                                   |
| **5** | **It admits what it doesn't know**          | Unverified links aren't called broken, missing rankings aren't drawn as numbers, a difference from a higher page isn't called the reason, and server timing isn't passed off as Core Web Vitals.                                                                                               |
| **6** | **It checks its own advice**                | After a fix, it compares rankings before and after, and rules out Google updates, other edits and normal movement before it says anything.                                                                                                                                                     |
| **7** | **Every decision is written down**          | [33 decision records](docs/decisions.md) give the reason for each choice and the alternatives that were turned down.                                                                                                                                                                           |

<details>
<summary><b>Security at a glance</b></summary>
<br />

- Passwords hashed with bcrypt (cost 12). A failed login takes the same time whether or not the email exists.
- The session lives in an `HttpOnly`, `SameSite=Lax` cookie, never in `localStorage`.
- Every state-changing request must come from an allowed origin (CSRF protection).
- Logins, scans, new keywords and comparisons are rate limited.
- All input is validated at the edge, and every error has the same shape.
- The server won't start with a weak or placeholder secret, and never logs one.
- Text from scanned pages is treated as untrusted when it is sent to the AI.

Details: [Security](docs/REFERENCE.md#security)

</details>

---

## Quick start

![Search: how to run it locally](docs/assets/q-start.svg)

You need [Docker](https://docs.docker.com/get-docker/) and a [Serper.dev](https://serper.dev) API key,
which is used for rank checks. A [Gemini](https://aistudio.google.com) key is optional.

```bash
git clone https://github.com/Prajin19/SEO-Analysis-Tool.git
cd SEO-Analysis-Tool
cp server/.env.example server/.env
```

Open `server/.env` and set two values:

| Setting          | Value                                                     |
| ---------------- | --------------------------------------------------------- |
| `JWT_SECRET`     | A random secret. Generate one with `openssl rand -hex 32` |
| `SERPER_API_KEY` | Your key from the Serper.dev dashboard                    |

Then start everything (the app, MongoDB and Redis) and open **http://localhost:8080**:

```bash
docker compose up --build
```

<details>
<summary><b>The build stops and asks for "network.host"?</b></summary>
<br />

The images are built on the host network so that they also work on IPv6-only connections, and some
Docker versions want permission for that. Grant it once, then start the app:

```bash
docker compose build --print | docker buildx bake --allow=network.host --file -
docker compose up
```

</details>

**Prefer to run it without Docker for the app?** See [Getting started](docs/REFERENCE.md#getting-started-without-docker-for-the-app).
**On Windows?** Follow the [step-by-step Windows guide](docs/RUNNING_LOCALLY.md).
**Just want one scan in the terminal?** After `npm install` and creating `server/.env`:

```bash
npm run scan -w server -- https://example.com
```

---

## User guide

![Search: how to use it step by step](docs/assets/q-guide.svg)

1. **Create an account.** Choose **Register** and enter an email and a password of at least 8 characters.
2. **Scan a page.** Open **New scan**, paste a full address such as `https://example.com/pricing` and
   start. It usually takes a few seconds, because the links are tested too.
3. **Read the score.** 90 and above is good, 50 to 89 needs work, below 50 is poor. The bar chart shows
   which sections cost you points.
4. **Fix from the top.** Work down **What to fix first**. Each entry says what is wrong and what to change.
5. **Read the report.** It appears below the panels by itself, usually moments after the scan.
6. **Scan again** after your changes and compare the two in **Scan history**.
7. **Track keywords.** Under **Keywords**, enter a search term, your domain and a country. The first
   check runs straight away, then every 6 hours. You can track up to 3.
8. **Follow the trend.** Click a keyword for its chart. Pick a period, hover to see single checks, switch
   Google updates on or off, or choose **Download CSV**.
9. **See what the pages above you have.** On a keyword's page, choose **Compare the pages** under
   **Why are they above me?** It uses the latest rank check, up to 5 times an hour.
10. **Check whether a fix worked.** On a keyword's page, set its **Watched page**. After your next edit,
    open **Changes**. A first verdict needs at least 7 days of checks before the edit, 3 days to settle
    and 7 days after.

---

## Testing and quality

![Search: is it tested?](docs/assets/q-quality.svg)

|            |                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1,596**  | automated tests (1,328 server, 193 client, 75 action), run on every push with a real Redis                                                        |
| **17,100** | lines of test code for 18,300 lines of application code                                                                                           |
| **0**      | real external services called by the tests                                                                                                        |
| **3**      | CI jobs: lint, formatting, types and tests; the Docker stack, built and tested through nginx; and, for pull requests, the project's own SEO check |

The tests cover what usually goes wrong in production: ten workers racing for one job, a lease that
expires halfway, a job cut off by a restart, website names that resolve to private addresses, and AI
answers that invent problems.

```bash
npm install
npm run lint && npm run typecheck && npm test
```

---

## People also ask

![Search: interview questions](docs/assets/q-ask.svg)

<details>
<summary><b>Why not let the AI produce the score?</b></summary>
<br />

The same page could get a different score each time, and nobody could say why. A fixed formula is
repeatable, testable and traceable to findings. AI is good at explaining, so that is all it does.
[Decisions 014 and 016](docs/decisions.md)

</details>

<details>
<summary><b>How can it know that a fix worked?</b></summary>
<br />

It can't prove it, and it doesn't claim to: a verdict says "improved after the change", never "because
of it". A move only counts if it is at least 2 places and larger than the keyword's normal movement.
Days touched by a Google update or another edit are left out, and if too few remain, the verdict is
"can't tell". [Decision 031](docs/decisions.md)

</details>

<details>
<summary><b>Does it know why another page ranks higher?</b></summary>
<br />

No, and nobody outside Google does. It shows what most of the pages above have in common that yours
lacks, and only if at least two of them have it. That gives you something to try, and the Changes page
then shows whether it moved the ranking. [Decision 032](docs/decisions.md)

</details>

<details>
<summary><b>Why does the pull request check compare instead of just scoring?</b></summary>
<br />

A score of 70 doesn't say whether this change caused it. Comparing with the live site does, and
problems that were there before don't bother the author. [Decision 033](docs/decisions.md)

</details>

<details>
<summary><b>Isn't a unique index enough to prevent duplicate rankings?</b></summary>
<br />

It stops two rows for the same slot, but not the wrong attempt from writing one. A stalled worker could
wake up after another has taken over and save an old result. The fencing token closes that gap: the save
and the check "do I still own this?" happen in one transaction.

</details>

<details>
<summary><b>Why is checking the URL before fetching not enough against SSRF?</b></summary>
<br />

DNS can return a public address for the check and an internal one a moment later for the connection.
Here the check happens inside the connection's own DNS lookup, so the address that is approved is the
address that is used.

</details>

<details>
<summary><b>Why MongoDB as a replica set?</b></summary>
<br />

Saving a ranking and updating its keyword must succeed or fail together. MongoDB only supports such
transactions on a replica set, and a single member is enough.

</details>

<details>
<summary><b>What are its limits today?</b></summary>
<br />

- Pages are read as HTML, without running JavaScript, so content rendered in the browser isn't seen.
- A verdict on a fix compares before and after. It isn't a controlled experiment, and edits to the body text aren't noticed.
- A comparison looks for the keyword in the same words and doesn't know about links from other sites. So far it has only been tested with made-up pages, not on real sites.
- The pull request check hasn't been tried on a real protected Vercel preview yet.
- Rankings cover the top 10 organic results, and speed is measured from the server, not by real visitors.
- The automated tests use a stand-in for Gemini. One live check, on a single public page with `gemini-3.5-flash-lite`, passed both gates and matched the scan's findings. Answer quality across many pages hasn't been evaluated.
- Outside Vercel, rate limits live in memory, so it is meant to run as one server process. On Vercel they are shared through Redis.
- Logging out clears the cookie, but a copied session token stays valid until it expires (7 days).
- On Vercel's free plan, rankings are checked once a day instead of every 6 hours ([decision 029](docs/decisions.md)). The Compose setup is for local use.

</details>

<details>
<summary><b>What would come next?</b></summary>
<br />

Moving scans into the queue, keeping rate limits in Redis, per-user budgets for paid calls, and sessions
that can be revoked.

</details>

---

### Related searches

[Reference: configuration, API, jobs](docs/REFERENCE.md) &nbsp;·&nbsp;
[Decision log](docs/decisions.md) &nbsp;·&nbsp;
[Windows setup guide](docs/RUNNING_LOCALLY.md) &nbsp;·&nbsp;
[Pull request check](docs/PULL_REQUEST_CHECK.md) &nbsp;·&nbsp;
[CI runs](https://github.com/Prajin19/SEO-Analysis-Tool/actions)

<p align="center"><sub>Designed and built by <a href="https://github.com/Prajin19">Prajin19</a> &nbsp;·&nbsp; <a href="LICENSE">MIT licence</a></sub></p>
