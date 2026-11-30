# Operations

How Condor's infrastructure is set up and run. Everything happens through GitHub
Actions; nobody deploys from a laptop.

## Environments

| | Production | Staging |
|---|---|---|
| Worker | `uscondor` | `uscondor-staging` |
| D1 database | `uscondor` | `uscondor-staging` |
| Raw source bucket (private) | `uscondor-raw` | `uscondor-raw-staging` |
| Site bucket (public) | `uscondor-site` | `uscondor-site-staging` |
| Daily cron (UTC) | 13:45 | 13:50 |

## Required GitHub secrets

`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `BLS_API_KEY`, `FRED_API_KEY`.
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

The Worker runs at 13:45 and 18:45 UTC (staging: 13:50 and 18:50). Each run:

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
