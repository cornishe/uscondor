# Working on Condor

Condor is an open, daily CPI-indexed US unit of account, live at uscondor.org
since 2027-01-01. People may put its values in contracts, so correctness and
permanence come before speed.

Read before changing anything: `SPEC.md` (the formula; if code and spec disagree,
the code is wrong) and `docs/OPERATIONS.md` (how it runs, and "Current status").

## Never

- Change, delete or recompute a published Condor value or a recorded CPI value.
  The database refuses it. Don't weaken or work around those triggers, including
  in a migration.
- Change the formula, rounding, cutoff or CPI series without a new formula
  version in `SPEC.md` that the owner has approved.
- Commit secrets, or ask for one in chat. They go in GitHub secrets, and `deploy`
  copies them to the Workers.
- Put a personal email address in a commit, a file or a pull request. This repo
  is public.

## Only when the owner says yes to that specific action

- Merging a pull request. A merge that touches `src/`, `migrations/`,
  `wrangler.toml` or the package files deploys to staging and then straight to
  production.
- Running a workflow that writes: `deploy`, `review`, `rebuild-site`, `seed`,
  `provision`, `backfill`, `set-launch-date`. Exception: `bls-relay` may be run
  to recover a missed BLS pull. It does nothing if today's pull already worked.

## Changes

- `main` is protected. Branch from it, one pull request per change, and the
  `test` check must pass.
- Before opening a pull request: `npm ci`, `npm test`, `npm run typecheck`.
- A bug fix needs a test that fails without the fix.
- Keep "Current status" in `docs/OPERATIONS.md` true in the same pull request.
- Files in `data/` on `main` are the original backfill; don't edit them. The
  `data` branch is the public audit trail and is written only by its workflow.

## Things that catch people out

- Days are New York days. Crons are in UTC. Tell the owner times in Mountain.
- The Cloudflare free plan allows 5 cron schedules (all used), 100,000 D1 row
  writes a day and 100 bound parameters per query.
- BLS often refuses Cloudflare's shared addresses (HTTP 429 or 403). That is
  normal: the Worker starts `bls-relay` on GitHub, which recovers it. Only
  "Action needed" emails need a person.
- GitHub runs timed workflows hours late. Don't build anything that depends on
  their timing.
- CSVs are rewritten only when a month is published, the launch date changes or
  `CSV_FORMAT` in `src/worker/site.ts` changes. `rebuild-site` refreshes only the
  page and `latest.json`.
- January 2027 rows are stored as `reconstructed` but are published. The launch
  date decides the label, never the stored `status`.
- To see what production published without reaching the site, read the `data`
  branch. Staging is behind a login.
- Bot Fight Mode in Cloudflare must stay off, or the audit trail gets a 403.
