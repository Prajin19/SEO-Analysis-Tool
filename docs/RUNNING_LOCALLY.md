# Running SEO Analyzer locally on Windows 11

A step-by-step guide for running and using the app on your own Windows machine. Every command
is for **PowerShell** (the default terminal in Windows 11). Run them from the repository folder,
for example `C:\Users\<you>\SEO Analysis`, unless a step says otherwise.

> **Two ways to run it.** **Path A (Docker Compose)** starts everything with one command and is
> the easiest way to just use the app. **Path B (developer)** runs the API and web app straight
> from your source code with auto-reload, for when you want to change code. Pick one.

## 1. What this app does

- You paste a web page's address and it checks the page's on-page SEO (title, description,
  headings, links, images, indexing, speed).
- It turns the results into a 0–100 score, charts and a "what to fix first" list.
- A background worker writes a report: by AI (Google Gemini) if you have a key, otherwise by
  fixed rules.
- You can track up to 3 keywords and see your Google position for each one over time.

## 2. Prerequisites

### Software

| Tool               | Why you need it                                                | Get it                                         |
| ------------------ | -------------------------------------------------------------- | ---------------------------------------------- |
| **Node.js 24**     | Runs the API, the web app's dev server and the tests (Path B)  | https://nodejs.org (the 24 LTS build)          |
| **Docker Desktop** | Runs MongoDB and Redis (both paths) and the whole app (Path A) | https://www.docker.com/products/docker-desktop |
| **Git**            | Gets and updates the code                                      | https://git-scm.com                            |

Check that Node.js 24 is installed; the project requires version 24 or newer.

```powershell
node --version
```

You should see `v24.` followed by more numbers, for example `v24.22.1`.

Check Git.

```powershell
git --version
```

You should see something like `git version 2.36.1.windows.1`.

Check that Docker is installed **and running** (start Docker Desktop first and wait until it
says "Engine running").

```powershell
docker info --format '{{.ServerVersion}}'
```

You should see a version number such as `29.8.0`. An error that mentions
`dockerDesktopLinuxEngine` means Docker Desktop isn't running yet.

### Accounts and keys

Create these accounts yourself. The guide never creates accounts or keys for you.

| Value            | Needed?                                       | Where it comes from                                                                                         |
| ---------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `SERPER_API_KEY` | **Required** (the API won't start without it) | Sign up at https://serper.dev and copy the API key from its dashboard. Each keyword check uses one request. |
| `GEMINI_API_KEY` | Optional                                      | Google AI Studio → "Get API key". Without it, every report is written by the rules instead of AI.           |
| `JWT_SECRET`     | **Required**                                  | Generated on your own machine with one command (section 3). No account needed.                              |

Keep all three secret: never paste them into chat, commit them or share screenshots of them.

## 3. Setting up `server/.env`

An **environment variable** is a named setting (like `PORT=4000`) that a program reads when it
starts, instead of having it written into the code. The API reads its settings from the file
`server/.env`, which Git ignores, so your secrets never end up in the repository.

1. Create your own copy from the example file (skip this if `server/.env` already exists; it
   would overwrite yours).

   ```powershell
   Copy-Item server\.env.example server\.env
   ```

   Nothing is printed. A new file `server\.env` now exists.

2. Generate a random `JWT_SECRET`, the key that signs login sessions.

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

   You should see one line of 43 random letters, digits, `-` and `_`. Copy it.

3. Open the file in Notepad and fill in the values from the table below, then save.

   ```powershell
   notepad server\.env
   ```

   Notepad opens the file.

**What each variable means**, and what to put in it. Path A (Docker Compose) **overrides** the
connection settings marked "ignored" with its own values, so one `.env` filled in for Path B
works for both paths.

| Variable                    | What it is                                                    | Path B value                                | Path A                            |
| --------------------------- | ------------------------------------------------------------- | ------------------------------------------- | --------------------------------- |
| `NODE_ENV`                  | Which mode the app runs in                                    | `development`                               | ignored (always `development`)    |
| `PORT`                      | Port the API listens on                                       | `4000`                                      | ignored                           |
| `MONGODB_URI`               | Where the database is                                         | `mongodb://localhost:27017/?replicaSet=rs0` | ignored                           |
| `MONGODB_DB_NAME`           | Name of the database                                          | `seo_analyzer`                              | ignored                           |
| `JWT_SECRET`                | Key that signs login sessions                                 | the value from step 2                       | **used**                          |
| `APP_ORIGINS`               | Web addresses allowed to send changes to the API (CSRF check) | `http://localhost:5173`                     | ignored (`http://localhost:8080`) |
| `TRUST_PROXY`               | How many proxies sit in front of the API                      | `0`                                         | ignored (`1`)                     |
| `REDIS_URL`                 | Where Redis is                                                | `redis://localhost:6379`                    | ignored                           |
| `SERPER_API_KEY`            | Your Serper key, for Google rankings                          | your key                                    | **used**                          |
| `RANK_CHECK_INTERVAL_HOURS` | Hours between rank checks: 6, 8, 12 or 24                     | `6`                                         | used                              |
| `SERPER_DAILY_CAP`          | Most Serper requests per day, protects your credits           | `50`                                        | used                              |
| `GEMINI_API_KEY`            | Your Gemini key; leave empty for rules-only reports           | your key, or empty                          | used                              |
| `GEMINI_MODEL`              | Which Gemini model writes reports                             | `gemini-3.5-flash-lite`                     | used                              |
| `GEMINI_DAILY_CAP`          | Most Gemini calls per day                                     | `200`                                       | used                              |

> The example file has an Atlas cloud address in `MONGODB_URI`. For local use, replace it with
> the Path B value above.

## 4. Path A: the easy way (Docker Compose)

**Docker Compose** starts several containers (small, isolated programs) together from the
recipe in `compose.yaml`: the database, Redis, the API and a web server. Only the web server is
reachable from your browser, on port 8080. Compose always sets the connection settings itself,
so your `.env` only has to supply the secrets (see the table above).

1. Build the images and start everything in the background. The first run downloads and builds
   for a few minutes; `--wait` returns once every health check passes.

   ```powershell
   docker compose up --build --detach --wait
   ```

   It ends with lines like `Container seo-analyzer-web-1 Healthy`. An error that the API
   "is unhealthy" usually means `JWT_SECRET` or `SERPER_API_KEY` is missing (check the logs, step 4).

2. Check that all four containers are running.

   ```powershell
   docker compose ps
   ```

   You should see `api`, `mongo`, `redis` and `web`, all `Up`; `api`, `mongo` and `redis`
   also say `(healthy)` (`web` has no health check of its own).

3. Open the app in your browser at **http://localhost:8080**.

   ```powershell
   Start-Process http://localhost:8080
   ```

   Your browser opens the "Log in" page.

4. Watch the API's log (useful when something looks wrong). Press `Ctrl+C` to stop watching; the
   app keeps running.

   ```powershell
   docker compose logs -f api
   ```

   You should see three lines, in any order: `API listening on http://localhost:4000 …`,
   `Rank tracking started …` and `Reports started …`.

5. Stop the app. Your accounts, scans and keywords are kept for next time.

   ```powershell
   docker compose down
   ```

   Each container is listed as `Removed`.

6. Stop the app **and delete all its data** (a fresh start).

   ```powershell
   docker compose down -v
   ```

   The containers and the volumes `seo-analyzer_mongo-data` and `seo-analyzer_redis-data` are
   listed as `Removed`.

## 5. Path B: the developer way

Here you run MongoDB and Redis in Docker, and the API and the web app directly with Node.js, so
code changes reload automatically. You need **three terminals** in the end: one for setup, one
for the API, one for the web app.

- **MongoDB** is the database. It must run as a **replica set**: a group of database servers
  that copy each other's data. Here it's a group of one, but only a replica set supports
  transactions (saving several changes all at once or not at all), which rank tracking needs.
- **Redis** is a fast in-memory store. The app uses it for the background job queue, a cache of
  Google results and the daily request counters.
- The **API** is the server program the web app talks to (on port 4000).

1. Start MongoDB as a one-member replica set named `rs0`. `--rm` means the container and its
   data are deleted when it stops.

   ```powershell
   docker run -d --rm --name seo-mongo -p 127.0.0.1:27017:27017 mongo:8 --replSet rs0 --bind_ip_all
   ```

   You should see one long container id.

2. Wait about 5 seconds, then turn it into a replica set (needed once per new container).

   ```powershell
   docker exec seo-mongo mongosh --quiet --eval "rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: 'localhost:27017' }] })"
   ```

   You should see a short block of text that includes `ok: 1`. If it says the server isn't ready, wait a few seconds and run it
   again.

3. Check that MongoDB is now the primary (writable) member.

   ```powershell
   docker exec seo-mongo mongosh --quiet --eval "rs.status().members[0].stateStr"
   ```

   You should see `PRIMARY` (it can say `SECONDARY` for a second or two right after step 2).

4. Start Redis.

   ```powershell
   docker run -d --rm --name seo-redis -p 127.0.0.1:6379:6379 redis:7
   ```

   You should see one long container id.

5. Check Redis.

   ```powershell
   docker exec seo-redis redis-cli ping
   ```

   You should see `PONG`.

6. Install the project's dependencies (needed once, and again after pulling new code).

   ```powershell
   npm install
   ```

   It ends with a line like `added … packages` or `up to date`, with no `npm error` lines. A
   `npm warn install-scripts …` message about packages such as `esbuild` is expected and harmless.

7. **In a second terminal** (in the repository folder), start the API with auto-reload. Leave it
   running.

   ```powershell
   npm run dev -w server
   ```

   You should see `API listening on http://localhost:4000 (NODE_ENV=development, database "seo_analyzer")`,
   then `Rank tracking started (every 6 h; 0 keyword(s) due now)` and a `Reports started (…)`
   line.

8. **In a third terminal**, start the web app. Leave it running.

   ```powershell
   npm run dev -w client
   ```

   You should see `Local: http://localhost:5173/`.

9. Open **http://localhost:5173** in your browser.

   ```powershell
   Start-Process http://localhost:5173
   ```

   Your browser opens the "Log in" page.

**Why exactly port 5173?** The web app's dev server acts as a **proxy**: it forwards every
`/api/...` request from your browser to the API on port 4000, so the browser only ever sees one
address. That keeps the login cookie working without extra setup. The API also has a **CSRF**
check (Cross-Site Request Forgery: another website tricking your browser into sending requests
to this app). It only accepts changes from the addresses in `APP_ORIGINS`, which is
`http://localhost:5173`. So the dev server is set to refuse to start on any other port (in
`client/vite.config.ts`), because from another port every login, scan and keyword would be
rejected with `403 CSRF_ORIGIN`.

`npm run db:setup -w server` (create the database collections and indexes) is optional: the API
does the same thing every time it starts.

## 6. Using the app (a guided tour)

Use http://localhost:8080 (Path A) or http://localhost:5173 (Path B).

1. **Register.** Click "Create an account", enter an email and a password of 8–72 bytes (the
   form counts bytes as you type), and submit. You land on the **Dashboard**.
2. **Run a scan.** Click **New scan**, enter a public address such as `https://example.com/` and
   click **Scan page**. You see "Scanning…" for a few seconds, then the scan result opens.
   Addresses on your own computer or network (`localhost`, `127.0.0.1`, `192.168.…`) are refused
   on purpose, to protect your network.
3. **Read the Overview dashboard.**
   - **SEO score** (0–100): 90+ good, 50–89 needs work, below 50 poor.
   - **Score by section**: a bar per section; the solid part is the points earned. Click
     "Show as a table" for the numbers.
   - **What to fix first**: every warning and problem, most important first, each with a
     "Fix:" line.
   - Panels for **Links**, **Images and alt text**, **Heading outline** and **Basic page-fetch
     timing** (measured from the server, not Core Web Vitals).
4. **Open Details.** Click **Details** above the dashboard for the same checks section by section,
   with every measurement. Click **Overview** to go back.
5. **Watch the report appear.** The **Report** panel says "The report is queued…" or "Writing the
   report…" and fills in by itself within a few seconds. Its first line tells you who wrote it:
   - `Written by AI (<model>) from the measurements above` means Gemini wrote it.
   - `Rules-based report · <reason>` means the rules wrote it. "AI reports are turned off on this
     server." means `GEMINI_API_KEY` is empty.
6. **Scan history.** Click **Scans**. Type a hostname such as `example.com` in "Filter by
   hostname" and click **Filter**; clear it to see all scans. "Load more" appears after 20 scans.
7. **Add a keyword.** ⚠️ **This spends one Serper request right away.** Click **Keywords**, enter a
   keyword (e.g. `example domain`), your domain without `https://` (e.g. `example.com`) and a
   country, and click **Add keyword**. It appears in the table; after a few seconds its position
   (or "Not in top 10") is filled in. You can track at most 3.
8. **See the ranking chart.** Click the keyword. The chart puts position 1 at the top; a check
   where the domain wasn't in the top 10 is a gap with a cross, never "0". Use **From**/**To** and
   **Apply** to pick dates. New checks are added every 6 hours (00, 06, 12, 18 UTC).
9. **Delete a keyword.** On **Keywords**, click **Delete** next to it and confirm. Its checks stop.
10. **Log out.** Click **Log out** at the top. You're back on "Log in".

## 7. Verify it works yourself

First set two variables for the API commands below (they last until you close the terminal).

- Path B:

  ```powershell
  $api = 'http://localhost:4000'; $origin = 'http://localhost:5173'
  ```

- Path A (everything goes through port 8080):

  ```powershell
  $api = 'http://localhost:8080'; $origin = 'http://localhost:8080'
  ```

Nothing is printed. `Invoke-RestMethod` and `Invoke-WebRequest` are PowerShell's commands for
calling a web address. (Don't use `curl` here: in Windows PowerShell `curl` is a different
command.) Commands that are expected to fail are wrapped in `try { } catch { }` so they print the
HTTP status code instead of a red error.

| #   | Step                                                       | Command or action                                                                                                                                                                                                                                                           | Expected result                                                                                                                    |
| --- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Health check                                               | `Invoke-RestMethod "$api/api/health"`                                                                                                                                                                                                                                       | `status` `ok`, `db` `up`                                                                                                           |
| 2   | Lint (code rules)                                          | `npm run lint`                                                                                                                                                                                                                                                              | finishes with no errors listed                                                                                                     |
| 3   | Formatting                                                 | `npm run format:check`                                                                                                                                                                                                                                                      | `All matched files use Prettier code style!`                                                                                       |
| 4   | Type check                                                 | `npm run typecheck`                                                                                                                                                                                                                                                         | no `error TS…` lines                                                                                                               |
| 5   | Tests                                                      | `npm test`                                                                                                                                                                                                                                                                  | every `Test Files` and `Tests` line says `passed` (some Redis tests show as `skipped`)                                             |
| 6   | Redis-backed tests (needs `seo-redis` from Path B running) | `$env:TEST_REDIS_URL = 'redis://127.0.0.1:6379'; npm test`                                                                                                                                                                                                                  | all `passed`, no `skipped`. Afterwards: `Remove-Item Env:TEST_REDIS_URL`                                                           |
| 7   | Scan from the command line (no `.env` needed)              | `npm run scan -w server -- https://example.com`                                                                                                                                                                                                                             | JSON starting with `"url": "https://example.com/"`                                                                                 |
| 8   | Private address is blocked                                 | `npm run scan -w server -- http://127.0.0.1/`                                                                                                                                                                                                                               | `Scan failed [BLOCKED_ADDRESS]: The URL points to a non-public address` (npm then prints a few `npm error` lines; that's expected) |
| 9   | Logged out → 401                                           | `try { Invoke-RestMethod "$api/api/auth/me" } catch { $_.Exception.Response.StatusCode.value__ }`                                                                                                                                                                           | `401`                                                                                                                              |
| 10  | CSRF: a foreign origin → 403                               | `try { Invoke-RestMethod -Method Post "$api/api/auth/logout" -Headers @{ Origin = 'http://evil.test' } } catch { $_.Exception.Response.StatusCode.value__; $_.ErrorDetails.Message }`                                                                                       | `403` and a message with `CSRF_ORIGIN`                                                                                             |
| 11  | Web app flows                                              | Follow the tour in section 6                                                                                                                                                                                                                                                | each step behaves as described                                                                                                     |
| 12  | Register from PowerShell (keeps the cookie in `$s`)        | `Invoke-RestMethod -Method Post "$api/api/auth/register" -Headers @{ Origin = $origin } -ContentType 'application/json' -Body '{"email":"check@example.com","password":"a long passphrase"}' -SessionVariable s`                                                            | `user : @{id=…; email=check@example.com; createdAt=…}` (email taken → `409`: use another)                                          |
| 13  | Add a keyword (**spends 1 Serper request**)                | `$k = Invoke-RestMethod -Method Post "$api/api/keywords" -WebSession $s -Headers @{ Origin = $origin } -ContentType 'application/json' -Body '{"term":"example domain","targetDomain":"example.com","country":"us"}'`                                                       | nothing printed; `$k.id` shows the new keyword's id                                                                                |
| 14  | Duplicate keyword → 409 (no new request)                   | `try { Invoke-RestMethod -Method Post "$api/api/keywords" -WebSession $s -Headers @{ Origin = $origin } -ContentType 'application/json' -Body '{"term":"example domain","targetDomain":"example.com","country":"us"}' } catch { $_.Exception.Response.StatusCode.value__ }` | `409`                                                                                                                              |
| 15  | One ranking row after the first check                      | wait ~10 s, then `(Invoke-RestMethod "$api/api/keywords/$($k.id)/rankings" -WebSession $s).items.Count`                                                                                                                                                                     | `1`                                                                                                                                |
| 16  | Serper daily counter in Redis                              | Path B: `docker exec seo-redis redis-cli get "serper-credits:$((Get-Date).ToUniversalTime().ToString('yyyy-MM-dd'))"` · Path A: same with `docker compose exec redis redis-cli get …`                                                                                       | `"1"`                                                                                                                              |
| 17  | Restart in the same 6-hour slot adds no row                | Path B: `Ctrl+C` in the API terminal, then `npm run dev -w server` again · Path A: `docker compose restart api`                                                                                                                                                             | log says `0 keyword(s) due now`; step 15 still `1`, step 16 still `"1"`                                                            |
| 18  | Clean up the test keyword                                  | `Invoke-RestMethod -Method Delete "$api/api/keywords/$($k.id)" -WebSession $s -Headers @{ Origin = $origin }`                                                                                                                                                               | nothing printed (HTTP 204)                                                                                                         |

Steps 1 and 9–18 need the app running (Path A or B). Steps 12–18 need a real `SERPER_API_KEY`,
and step 13 uses one Serper request.

## 8. Troubleshooting

| Symptom                                                                                                                             | Cause                                                                                                                                                      | Fix                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `error during connect … dockerDesktopLinuxEngine` or `Cannot connect to the Docker daemon`                                          | Docker Desktop isn't running                                                                                                                               | Start Docker Desktop and wait for "Engine running", then try again.                                                                                                                                                                                                                                                                    |
| `Bind for 127.0.0.1:27017 failed: port is already allocated` (or 6379, 8080), `Port 5173 is already in use`, or `EADDRINUSE … 4000` | Another program, or an old copy of this app, already uses that port                                                                                        | Find it with `Get-NetTCPConnection -State Listen -LocalPort 5173 \| Select-Object OwningProcess` (change the port), then `Get-Process -Id <number>` to see what it is, and close that program. Old containers: `docker ps`, then `docker stop <name>`. Don't run Path A and Path B's containers at the same time if you don't need to. |
| `npm.ps1 cannot be loaded because running scripts is disabled on this system`                                                       | PowerShell's execution policy blocks npm's script wrapper                                                                                                  | Type `npm.cmd` instead of `npm` (e.g. `npm.cmd install`), or allow local scripts once for your user: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.                                                                                                                                                                            |
| The API stops at start with `Invalid environment configuration:` and a list such as `- JWT_SECRET: …`                               | A variable in `server/.env` is missing or invalid. It names the variable but never prints its value                                                        | Fix that variable (section 3). An empty value counts as missing. A `JWT_SECRET` with words like `secret` or `change`, or that's too short, is rejected: generate a new one.                                                                                                                                                            |
| The API hangs at start, then fails with a MongoDB server-selection timeout; or rank results fail with a transaction error           | MongoDB isn't running as a replica set (`rs.initiate` wasn't run), or `MONGODB_URI` lacks `?replicaSet=rs0`                                                | Run step 2 of Path B again, check step 3 says `PRIMARY`, and use `mongodb://localhost:27017/?replicaSet=rs0`.                                                                                                                                                                                                                          |
| The API stops at start with `REDIS_UNAVAILABLE`                                                                                     | Redis isn't running, or `REDIS_URL` is wrong                                                                                                               | Start `seo-redis` (Path B step 4), check `PONG` (step 5), and use `REDIS_URL=redis://localhost:6379`.                                                                                                                                                                                                                                  |
| Logging in, scanning or adding a keyword fails with "address it does not trust" / `403 CSRF_ORIGIN`                                 | The page's address isn't in `APP_ORIGINS`, e.g. you opened `http://127.0.0.1:5173` instead of `http://localhost:5173`, or the web app runs on another port | Use exactly `http://localhost:5173` (Path B) or `http://localhost:8080` (Path A). For Path B keep `APP_ORIGINS=http://localhost:5173` and restart the API after changing `.env`.                                                                                                                                                       |
| You log in but are sent straight back to "Log in"                                                                                   | `NODE_ENV` isn't `development`, so the session cookie is marked `Secure` (HTTPS only) and the browser drops it on plain `http://localhost`                 | Set `NODE_ENV=development` in `server/.env` and restart the API (Path A always uses `development`).                                                                                                                                                                                                                                    |
| The report stays on "The report is queued…"                                                                                         | The report worker isn't running (API stopped, or Redis was down when the scan finished)                                                                    | Restart the API (Path B: `Ctrl+C`, then `npm run dev -w server`; Path A: `docker compose restart api`). At startup it queues every unfinished report. Check the log for `Reports started (…)`.                                                                                                                                         |
| Every report says `Rules-based report · The AI service was unavailable.`                                                            | Gemini rejected the calls, often because `GEMINI_MODEL` names a model Google has retired, or the key is wrong                                              | Check the API log for the Gemini error, look up a current model name in Google's model list, set `GEMINI_MODEL`, and restart the API. The rules report is a working fallback in the meantime.                                                                                                                                          |
| A scan fails with "private or internal network"                                                                                     | You scanned `localhost` or a private address; the scanner refuses these on purpose (SSRF protection)                                                       | Scan a public site instead.                                                                                                                                                                                                                                                                                                            |

## 9. Clean up / reset

**Path A**

Stop the app but keep the data:

```powershell
docker compose down
```

The containers are listed as `Removed`.

Stop the app and delete all data (users, scans, keywords, queues):

```powershell
docker compose down -v
```

The containers and the two `seo-analyzer_…` volumes are listed as `Removed`.

**Path B**

1. Press `Ctrl+C` in the API terminal and in the web app terminal. The API logs
   `Shutdown complete`.
2. Stop the two containers. Because they were started with `--rm`, this also deletes their data.

   ```powershell
   docker stop seo-mongo seo-redis
   ```

   You should see `seo-mongo` and `seo-redis` printed back.

`server/.env` stays where it is; delete it yourself only if you want to start the configuration
over.

## 10. Cheat sheet

| Command                                                                                            | What it does                                                 |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `docker compose up --build --detach --wait`                                                        | Path A: start the whole app on http://localhost:8080         |
| `docker compose logs -f api`                                                                       | Path A: follow the API's log                                 |
| `docker compose down`                                                                              | Path A: stop (add `-v` to also delete the data)              |
| `docker run -d --rm --name seo-mongo -p 127.0.0.1:27017:27017 mongo:8 --replSet rs0 --bind_ip_all` | Path B: start MongoDB (then `rs.initiate`, section 5 step 2) |
| `docker run -d --rm --name seo-redis -p 127.0.0.1:6379:6379 redis:7`                               | Path B: start Redis                                          |
| `npm run dev -w server`                                                                            | Path B: run the API on port 4000 with auto-reload            |
| `npm run dev -w client`                                                                            | Path B: run the web app on http://localhost:5173             |
| `docker stop seo-mongo seo-redis`                                                                  | Path B: stop and delete the database containers              |
| `npm run lint; npm run format:check; npm run typecheck; npm test`                                  | Run all four quality checks                                  |
| `npm run scan -w server -- https://example.com`                                                    | Scan one page from the command line                          |
