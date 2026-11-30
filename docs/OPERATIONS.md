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
