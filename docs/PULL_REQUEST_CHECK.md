# SEO check for pull requests

A GitHub Action that compares the changed version of your site with the live one, and comments on the
pull request what the change breaks or fixes. It needs no account, API key or AI.

- [Setup](#setup)
- [Settings](#settings)
- [How to read the comment](#how-to-read-the-comment)
- [What it leaves out on purpose](#what-it-leaves-out-on-purpose)
- [Security](#security)
- [Limits](#limits)
- [Working on it](#working-on-it)

## Setup

Add one of these files to **your** repository, and change `live-url` and `pages`.

### Without a preview service

GitHub's machine builds your site and serves it to itself. This works for pull requests from forks too,
and is how this project checks its own.

```yaml
# .github/workflows/seo.yml
name: SEO check
on: pull_request

permissions:
  contents: read
  pull-requests: write # for the comment

concurrency:
  group: seo-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  seo:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - run: npm ci && npm run build
      - run: |
          npm run preview -- --port 4173 &
          curl --silent --fail --output /dev/null --retry 20 --retry-delay 1 --retry-connrefused http://localhost:4173/
      - uses: Prajin19/SEO-Analysis-Tool@main
        with:
          preview-url: http://localhost:4173
          live-url: https://www.example.com
          pages: |
            /
            /pricing
          allow-local: true
```

Replace the commands with the ones that build and start your site.

### With Vercel previews

Vercel tells GitHub when a preview is ready, and the check finds the pull request by its commit. The
file must be on your default branch before it runs.

```yaml
# .github/workflows/seo.yml
name: SEO check
on:
  repository_dispatch:
    types: [vercel.deployment.success]

permissions:
  contents: read
  pull-requests: write # for the comment

concurrency: seo-${{ github.event.client_payload.git.sha }}

jobs:
  seo:
    if: github.event.client_payload.environment == 'preview'
    runs-on: ubuntu-latest
    steps:
      - uses: Prajin19/SEO-Analysis-Tool@main
        with:
          preview-url: ${{ github.event.client_payload.url }}
          live-url: https://www.example.com
          vercel-bypass-secret: ${{ secrets.VERCEL_BYPASS_SECRET }}
```

Previews are usually behind a Vercel login. To let the check in, turn on **Protection Bypass for
Automation** in the Vercel project's settings and save its secret in GitHub as `VERCEL_BYPASS_SECRET`.
Leave the last line out if your previews are public.

Other services that use GitHub's `deployment_status` event work too: pass
`github.event.deployment_status.environment_url` as `preview-url`.

> `@main` always uses the newest version. To decide yourself when it changes, put a commit id there.

## Settings

| Setting                | Needed | Default   | Meaning                                                                                                               |
| ---------------------- | ------ | --------- | --------------------------------------------------------------------------------------------------------------------- |
| `preview-url`          | yes    |           | The changed site's address, without a path                                                                            |
| `live-url`             | yes    |           | The live site's address, without a path                                                                               |
| `pages`                |        | `/`       | Paths to check, one per line, at most 5                                                                               |
| `fail-on-new-problems` |        | `false`   | `true` makes the check fail when the change adds a problem                                                            |
| `allow-local`          |        | `false`   | `true` allows a site on the same machine, such as `http://localhost`                                                  |
| `vercel-bypass-secret` |        |           | Lets the check past Vercel's login. Needs an `https` preview address                                                  |
| `github-token`         |        | automatic | Lets it comment. Keep the default: with a personal token, it can't find its own comment and posts a new one each time |

With `fail-on-new-problems`, a preview that can't be read fails as well: passing would claim a check
that never happened. A live site that is down doesn't fail it.

## How to read the comment

| Label        | Meaning                                                                         |
| ------------ | ------------------------------------------------------------------------------- |
| **New**      | A problem the live page doesn't have                                            |
| **Worse**    | The live page has it too, but less of it, such as fewer images without alt text |
| **Better**   | Less of it than on the live page                                                |
| **Fixed**    | A problem of the live page that is gone                                         |
| **Not sure** | A broken link that may have another cause, or may work once the change is live  |
| **To fix**   | Every problem of a page the live site doesn't have yet                          |

Problems that were there before are only counted. There is one comment per live site, updated on every
push. The same result is on the run's summary page.

## What it leaves out on purpose

- **Speed.** It differs on every run and between servers, so both versions are scored with the live
  page's speed.
- **The preview's `noindex` header**, which hosts add to keep previews out of search engines. A
  `noindex` in the page itself still counts.
- **A canonical link to the live site.** On a preview, that is correct.
- **Links to live pages that don't exist yet.** They may arrive with this change.
- **Login pages.** If the preview leads somewhere the live page doesn't, there is no score.

## Security

- **Pull requests from forks** get a read-only token from GitHub, so there is no comment, only the
  summary page. Don't switch to `pull_request_target` to get around that if your workflow builds the
  pull request's code: it would run a stranger's code with your permissions.
- **The Vercel secret** is only sent to the preview's own address. This is decided again at every
  redirect.
- **Addresses:** private networks can't be reached. `allow-local` opens the machine itself and nothing
  else.
- **Text from pages** is never printed in the log, where GitHub would obey some of it, and addresses are
  shown as plain code in the comment.
- **It only edits its own comment:** one with its hidden marker that was also written by GitHub's bot.

## Limits

- Pages are read as HTML, without running JavaScript. A site that builds its pages in the browser looks
  nearly empty to it.
- At most 25 links are tested per page.
- The site must be at the root of its address, not in a folder such as `example.com/shop`.
- So far it has only run on the author's computer, with a stand-in for GitHub and with this
  project's live site. The Vercel setup follows Vercel's documentation but hasn't been tried with a real
  protected preview.

## Working on it

The code is in `action/` and reuses the scanner in `server/` and the scoring in `shared/`. GitHub runs
the packaged file `action/dist/index.js`, so rebuild it after a change to any of the three. A test fails
if you forget.

```bash
npm run build -w action
npm test -w action
```

The reasoning is in [decision 033](decisions.md).
