# Condor

**The US Constant Dollar Project.** Condor is an open, daily inflation-indexed unit of account for the United States, modeled on Chile's [Unidad de Fomento](https://en.wikipedia.org/wiki/Unidad_de_Fomento) (UF).

1 Condor was worth $1.00 on January 1, 1913. Since then it has grown with the Consumer Price Index, so a price set in Condor keeps its purchasing power. Today's value, the values already set for the coming weeks, and the full history since 1913 are at **[uscondor.org](https://uscondor.org)**.

## The name

- **CONDOR** = **CON**stant **DO**llar **R**eference
- Recursively, in the tradition of GNU (GNU's Not Unix): **CONDOR**'s **O**ur **N**ew **D**ollar **O**f **R**eference
- The Andean condor is on Chile's coat of arms, a nod to the UF that inspired the project.

## How it works

- **Source:** CPI-U, U.S. city average, all items, not seasonally adjusted (BLS series `CUUR0000SA0`). The unadjusted series is used because it is essentially never revised.
- **Monthly target:** at the end of month M, 1 Condor = CPI(M−2) ÷ CPI(January 1913).
- **Daily values:** within each month, the value grows by the same percentage every day to reach the target, as the UF does. There are no jumps when new data comes out.
- **Set in advance:** each month uses the latest CPI that BLS published by the 25th of the previous month, so every value is known about a week before its month starts.
- **Missing or late data:** if BLS publishes nothing in time (as with October 2025, cancelled by the government shutdown), the month holds flat and the next month catches up automatically.
- **Permanent:** once a value is published it never changes. If BLS later revises a number, the revision is logged and disclosed, not applied.

The complete rules are in **[SPEC.md](SPEC.md)**, which is normative: if code and spec disagree, the code is wrong.

## Data

Everything is free to use under [CC0](data/LICENSE), with no attribution required (though it's appreciated).

| File | Contents |
|---|---|
| [`/data/daily.csv`](https://uscondor.org/data/daily.csv) | Every day since 1913-01-01, including values set in advance |
| [`/data/monthly.csv`](https://uscondor.org/data/monthly.csv) | First and last value of each month, with the CPI month used |
| [`/data/yearly.csv`](https://uscondor.org/data/yearly.csv) | January 1 of each year |
| [`/data/latest.json`](https://uscondor.org/data/latest.json) | Today's value and the scheduled values |
| [`/data/checksums.txt`](https://uscondor.org/data/checksums.txt) | SHA-256 of each CSV |

The [`data` branch](../../tree/data) is a daily snapshot of what uscondor.org published. Its history is the public record that published values never change.

The original backfill (raw BLS and FRED responses with their hashes, and the report) is in [`data/`](data/) on `main`.

## How it runs

A Cloudflare Worker runs on a schedule. It pulls CPI from BLS, cross-checks new values against FRED, records them in D1 (append-only; the database rejects changes to recorded values), publishes each month after its cutoff, rebuilds the static site in R2, and emails the operator when anything needs attention. Visitors only download static files.

| Path | What it is |
|---|---|
| `SPEC.md` | The formula and rules |
| `src/engine/` | Pure implementation of the spec |
| `src/sources/` | BLS and FRED clients |
| `src/worker/` | The scheduled job, alerts, and site publishing |
| `src/site/` | The static page and chart |
| `migrations/` | D1 schema |
| `scripts/` | Backfill, seeding, local preview |
| `docs/OPERATIONS.md` | Setup, daily operation, resolving alerts |

Development:

```sh
npm ci
npm test                                   # engine, sources, rules, site
npx tsx scripts/preview-site.ts /tmp/site  # render the site from the backfill
```

## License

Code: [Apache License 2.0](LICENSE). Data: [CC0 1.0](data/LICENSE).

Condor is an independent project. It is not affiliated with the U.S. government or the Bureau of Labor Statistics, and it is not financial advice.
