# Operations

How Condor's infrastructure is set up and run. Everything happens through GitHub
Actions; nobody deploys from a laptop.

## Current status

Last updated: 2026-12-20.

- **Built and live:** formula v1, engine, backfill, daily job, static site, email
  alerts, the audit trail and the GitHub backup pull. Production and staging both
  run on their schedules.
- **November CPI is recorded:** 336.04, released 2026-12-10 and pulled that day by
  `bls-relay` in both environments. No review was needed. It is lower than
  October's 337.511, so Condor drifts down about 0.4% during January 2027. That is
  correct: unadjusted prices fell that month.
- **Phase 7 (now):** launch on **2027-01-01** (SPEC §7.3). Until the launch date is
  set, every value is "reconstructed".
- **What to expect:**
  - About 2026-12-26: the job publishes January 2027 values and sends a
    "Published 2027-01" email.
  - Then set the launch date (see "Setting the launch date"). Staging was set
    on 2026-12-26; production follows once staging's CSVs check out. It must be done
    before 2026-12-31 at 10 pm Mountain (midnight New York).
  - Anything else in the inbox is worth a look (see "Resolving alerts").
- **Known quirks:** a single failed BLS request is logged, not emailed. BLS
  refuses Cloudflare's shared addresses at busy times (HTTP 429, "Requests Per
  Second Limit Exceeded"), especially on CPI release mornings; the Worker retries
  for about 7 minutes, then starts the `bls-relay` workflow, which pulls from
  GitHub instead (see "Backup pull from GitHub"). BLS has also answered HTTP 403
  (2026-12-18), which is handled the same way. D1 write
  alerts right after seeding are expected (a seed is about 85,000 writes). Cloudflare
  Bot Fight Mode must stay off, or the audit trail gets a 403.
- **Owner:** Abbie (Boise, Mountain time). Condor's day boundaries are New York time.

Update this section whenever the phase or the expected next event changes.

## Environments

| | Production | Staging |
|---|---|---|
| Worker | `uscondor` | `uscondor-staging` |
| D1 database | `uscondor` | `uscondor-staging` |
| Raw source bucket (private) | `uscondor-raw` | `uscondor-raw-staging` |
| Site bucket (public) | `uscondor-site` | `uscondor-site-staging` |
| Daily cron (UTC) | 13:45, 18:45 (retry), 05:05 (site) | 13:50, 05:05 (site) |
| Backup BLS pull (`bls-relay`, GitHub, UTC) | 14:15, 19:15 | 14:15, 19:15 |
| Relay endpoint | `uscondor.org/api/ingest/bls` | `staging-ingest.uscondor.org/api/ingest/bls` |

## Required GitHub secrets

`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `BLS_API_KEY`, `FRED_API_KEY`,
`INGEST_TOKEN` (a long random string shared by `bls-relay` and the Worker; make
one with `openssl rand -hex 32`. Without it the backup pull is off),
`RELAY_DISPATCH_TOKEN` (a GitHub fine-grained token that lets the Worker start
the backup pull; see "Backup pull from GitHub").
The Cloudflare token needs: Account – Workers Scripts Edit, D1 Edit, Workers R2
Storage Edit; Zone (uscondor.org) – Workers Routes Edit, DNS Edit, Cache Purge.

## First-time setup (in order)

1. **Provision.** Actions → `provision` → Run workflow. Creates the databases and
   buckets, applies the schema, and pushes an `infra/provisioned-<run id>` branch
   with the database IDs. Open a PR from it and merge.
2. **Deploy.** Merging step 1 triggers `deploy`, which deploys staging then
   production and sets the Worker secrets.
3. **Seed staging.** Actions → `seed` → environment `staging`. Loads the reviewed
   backfill into the empty database and copies the raw files to R2. Refuses to
   run against a database that already has data.
4. **Seed production.** Same, with environment `production`.

## Routine operation

- `deploy` runs automatically whenever Worker code, migrations or `wrangler.toml`
  change on `main`.
- Schema changes are new files in `migrations/`; never edit an applied migration.
- Published rows cannot be changed or deleted: the database rejects it.

## The daily job

The Worker runs at 13:45 and 18:45 UTC (staging: 13:50 only; the free plan allows 5 cron schedules per account). Each run:

1. Pulls the last two years of CPI-U from BLS. The raw response goes to the raw
   bucket under `pulls/bls/`, and every attempt is logged in `source_pulls`.
2. Records any new month, with today as its release date, after checking it
   against SPEC §10 and FRED. Doubtful values go to `review_queue` instead.
   A value BLS now reports differently from what was recorded is logged in
   `cpi_revisions` and never applied.
3. Publishes every month whose cutoff (the 25th of the previous month) has passed,
   in one transaction per month. Publishing waits if the BLS pull failed today or
   if an earlier CPI value is still in review.
4. Emails `ALERT_EMAIL_TO` when something happened: a value recorded, a month
   published, or anything that needs a person. Identical messages are sent at
   most once a day.

### Backup pull from GitHub (`bls-relay`)

BLS limits requests per second per address, and Cloudflare Workers share their
outgoing addresses with many other customers. At busy times, CPI release
mornings above all, BLS refuses the Worker's pull with HTTP 429 and the text
"BLS API Requests Per Second Limit Exceeded" (first seen 2026-12-10, when every
Worker pull failed while the same key worked from a home connection). Waiting
longer (the Worker retries a 429 for about 7 minutes) may not be enough.

So the `bls-relay` workflow runs on GitHub, whose addresses BLS treats
separately. **When the Worker's own BLS pull fails, the Worker starts it right
away** through GitHub's API (a started run begins within seconds). It is also
timed for 30 minutes after each Worker pull, as a second safety net, but GitHub
runs timed workflows late, often by hours (December 2026: 3 to 15 hours), so
the timer alone is not enough. For each environment the workflow:

1. Asks the Worker (`POST /api/ingest/bls` with an empty body and the
   `INGEST_TOKEN`) whether a BLS pull already succeeded today. If so it stops
   and never contacts BLS, so on normal days it does nothing.
2. Otherwise fetches from BLS exactly as the Worker would.
3. Posts BLS's raw reply to the same endpoint. The Worker then runs its normal
   daily job on it: stores it in R2, logs it in `source_pulls` (marked
   "relayed by GitHub Actions"), records or queues new values, and publishes.

**Emails.** When the Worker starts the backup, no alert is sent. What you get:

- **The backup worked:** one "BLS pull OK through the GitHub backup" email.
  Nothing to do.
- **BLS refused GitHub too:** a "Needs attention" email. The workflow reports
  the failure to the Worker, which logs it and sends the alert.
- **The backup never ran or never reported back:** the 05:05 UTC run (just after
  midnight in New York) alerts if the day ended with no successful pull.
- **The Worker could not start the backup:** a "Needs attention" email at once.

A failed run also shows as failed in the Actions tab. GitHub emails failures of
a scheduled workflow only to whoever last changed its schedule, which may not be
the owner, so don't count on that email.
To pull right away (for example, after a morning of 429s), run Actions →
`bls-relay` → Run workflow.

**The `RELAY_DISPATCH_TOKEN`** is a GitHub fine-grained personal access token:
resource owner `cornishe`, repository access only `cornishe/uscondor`,
repository permission Actions: Read and write (Metadata: Read-only comes with
it), nothing else. Save it as the `RELAY_DISPATCH_TOKEN` repository secret;
`deploy` copies it to both Workers. If it expires or is revoked, the alert says
"Could not start the backup BLS pull on GitHub (HTTP 401 ...)": make a new token
the same way, replace the secret, and re-run `deploy`.

Staging's endpoint has its own hostname, `staging-ingest.uscondor.org`, because
`staging.uscondor.org` is behind Cloudflare Access, which GitHub can't log in
to. The Worker answers only `/api/ingest/bls` there, and only with the token.

### Email setup

Email Routing must be enabled on uscondor.org, the recipient must be a verified
destination address, and the `ALERT_EMAIL_TO` GitHub secret must hold that
address. Without them the job still runs and logs alerts instead of emailing.

## Resolving alerts (the `review` workflow)

| Situation | Action |
|---|---|
| A value is in review and looks right | `accept` with its `review_id` |
| A value was first seen after a Condor outage | `accept`, and set `release_date` to the real BLS release date |
| A value is wrong | `reject` with a reason; it is queued again if BLS keeps reporting it |
| BLS published but Condor never fetched it | `record` with `ref_month`, `value`, `release_date`, and a link to the BLS release as `evidence` |

Months that were waiting are published on the next scheduled run.

## The website

The Worker rebuilds the site on every run and writes it to the site bucket:
`index.html`, `data/latest.json`, and, when a month is published, `data/daily.csv`,
`data/monthly.csv`, `data/yearly.csv` and `data/checksums.txt`. A run at 05:05 UTC
rolls the page over to the new day without contacting BLS. Visitors only download
static files; they never touch D1. The one exception is the contact form, below,
which posts to the Worker.

### One-time Cloudflare setup

1. **Connect the domains.** R2 → `uscondor-site` → Settings → Custom Domains →
   Connect Domain → `uscondor.org`. Then R2 → `uscondor-site-staging` → the same,
   with `staging.uscondor.org`.
2. **Serve the home page.** R2 has no index documents, so `/` must be rewritten
   to `/index.html`: Rules → Create rule → URL Rewrite Rule. Name it
   "Home page", match "Custom filter expression" `(http.request.uri.path eq "/")`,
   then Path → Rewrite to → Static → `/index.html`. Leave the query unchanged.
   One rule covers both domains.
3. **Respect our cache headers.** Caching → Configuration → Browser Cache TTL →
   "Respect Existing Headers". Without this, Cloudflare overrides the headers the
   Worker sets (the CSVs were served with a 4 hour lifetime instead of 1 hour).
   Do this before step 4.
4. **Cache the page and JSON at the edge.** Cloudflare caches only static file
   types by default, so `index.html`, `latest.json` and `checksums.txt` would be
   read from R2 on every visit. Caching → Cache Rules → Create rule. Name it
   "Site", match hostname equals `uscondor.org` (add `staging.uscondor.org` with
   "or" if wanted), then Cache eligibility → Eligible for cache, Edge TTL → "Use
   cache-control header if present, bypass cache if not". The page then lags a new
   day by at most about 5 minutes at the edge, plus up to 5 in a visitor's browser.
5. **Compress the CSVs.** Cloudflare does not compress `text/csv` by default, and
   `daily.csv` is about 2 MB. Rules → Compression Rules → Create rule. Name it
   "CSV", match `(http.request.uri.path.extension eq "csv")`, then Enable
   compression with the default algorithms. Checksums are unaffected (they cover the
   uncompressed bytes, and the `audit-trail` workflow uses plain `curl`, which does
   not ask for compression).

### Staging is login-only (Cloudflare Access)

`staging.uscondor.org` sits behind Cloudflare Access so nobody quotes its test
values. Only the owner's email can log in, with a one-time code sent by email.
Nothing automated is affected: the audit trail reads production only, the
Worker and `rebuild-site` write to the bucket directly, not through the website,
and `bls-relay` reaches staging through `staging-ingest.uscondor.org`, which is
deliberately outside Access (it accepts only token-authenticated relays).

Setup, done 2026-12-05 (Cloudflare dashboard; Zero Trust is now called
"Cloudflare One", team domain `cornishe.cloudflareaccess.com`, Free plan):

1. Cloudflare One → Access → Applications → **Add an application** →
   **Self-hosted and private** → Continue.
2. **Destinations → Public hostnames:** subdomain `staging`, domain
   `uscondor.org`, path empty. Never the bare `uscondor.org`: that would lock out
   the public site and break the audit trail.
3. **Access policies → Create new policy:** name "Owner", action **Allow**,
   Include → **Emails** → the owner's address. Session duration 1 month.
4. Login method: One-time PIN. Save.
5. **Check:** staging shows "Log in to staging" (Cloudflare Access); production
   (`uscondor.org`) still opens with no login.

To let Claude check staging, open it once in the Claude desktop app's built-in
browser and log in there; that login lasts the session duration (1 month). An
automated check would need an Access service token instead (none exists today).
The staging contact form works once you are logged in.

## Contact form

The page's Contact section posts to `/api/contact`. A Worker route matches only
that path (`uscondor.org/api/contact`, `staging.uscondor.org/api/contact`); every
other request still goes straight to R2. The Worker emails the message to
`ALERT_EMAIL_TO` from `contact@uscondor.org`, with Reply-To set to the sender, so
replying in your mail program answers them. Nothing is stored in D1.

Spam defenses, in order: same-site `Origin` only and a 16 KB size cap; a hidden
honeypot field and a 3 second minimum fill time (bots that trip these are told
"sent" and dropped); 3 messages per IP per minute (Workers rate limiting binding);
and Cloudflare Turnstile, checked server-side against the hostname and action.
Bot Fight Mode is not needed and must stay off (see Known quirks).

The form stays hidden until `TURNSTILE_SITE_KEY` is set, so it is safe to deploy
before setup. Setup, once:

1. Cloudflare dashboard → Turnstile → Add widget. Name "Condor contact",
   hostname `uscondor.org` (it covers `staging.uscondor.org` too; the dashboard
   only offers zones), mode Managed.
2. Put the **secret key** in the `TURNSTILE_SECRET_KEY` GitHub secret.
3. Put the **site key** (public) in `wrangler.toml` as `TURNSTILE_SITE_KEY`, under
   both `[vars]` and `[env.staging.vars]`, by PR. Merging deploys it.
4. The form appears at the next scheduled run, or run `rebuild-site` to see it now.

Done 2026-12-05: widget "Condor contact" on `uscondor.org`, site key in `wrangler.toml`.

If the form answers "not available right now", the secret or the email settings
are missing; check the `deploy` run's warnings.

## Setting the launch date

The launch date (SPEC §7.3) is the first date whose value is "published". From
then on every value is permanent. The `set-launch-date` workflow writes it, and
the database refuses any later change or removal (migration 0002), so it can be
done only once per environment.

1. Check that the month before launch was published normally (for 2027-01-01, the
   "Published 2027-01" email around 2026-12-26) and that nothing is waiting in
   review.
2. Run `set-launch-date` with environment `staging`, the date (YYYY-MM-01, after
   today in New York time) and `PUBLISH` in the confirm box.
3. Check staging: after its next scheduled run (05:05 or 13:50 UTC), `daily.csv`
   shows `published` from the launch date on. `rebuild-site` does not refresh the
   CSVs; it rebuilds only the page and `latest.json`.
4. Run it again with environment `production`. Its CSVs follow at the next
   scheduled run (05:05, 13:45 or 18:45 UTC).

The launch month is stored before the launch date is set, so its rows in
`daily_values` and `periods` keep the status `reconstructed` for good (they are
append-only). The website, `latest.json` and the CSVs ignore that column and use
the launch date instead.

The site starts saying "published in advance" on the launch date itself; before
then it still describes every value as reconstructed.

## Audit trail

The `audit-trail` workflow runs daily at 15:30 UTC. It downloads the published
files from uscondor.org, verifies them against `checksums.txt`, fails if any
previously published date now has a different value, and commits the files to
the `data` branch. The branch's history is the public record of what was published
and when.
