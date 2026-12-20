# Condor Specification

**Formula version:** 1
**Status:** Approved. Formula version 1 governs every value from the launch date, 2027-01-01, onward.

Condor (CONstant DOllar Reference) is a unit of account for the United States whose value in US dollars rises and falls with the Consumer Price Index. It is modeled on Chile's Unidad de Fomento (UF).

This document is normative. If code and this specification disagree, the specification wins and the code is a bug. The words MUST, MUST NOT, and MAY are used as in RFC 2119.

---

## 1. Definitions

| Term | Meaning |
|---|---|
| **Series** | BLS series `CUUR0000SA0`: CPI for All Urban Consumers (CPI-U), U.S. city average, All items, **not seasonally adjusted**, base period 1982–84 = 100. |
| **I(m)** | The value of the Series for reference month *m*, as recorded by Condor (see §6). |
| **Month M** | A calendar month. Condor values are computed one month (one *period*) at a time. |
| **D(M)** | The number of days in month M (28–31). |
| **Cutoff(M)** | 23:59:59 America/New_York time on the 25th day of month M−1. |
| **Base** | 1 Condor = 1.0000 USD on 1913-01-01. |
| **I_base** | I(1913-01), the first value of the Series. |

All calendar dates are dates in the America/New_York time zone. A Condor value for a date applies for that entire date.

## 2. Why this Series

- **CPI-U** is the most widely used US inflation measure and the one most contracts reference.
- **Not seasonally adjusted:** BLS revises seasonally adjusted figures every year; the unadjusted Series is essentially final when first published. A unit of account must not depend on numbers that change later.
- **U.S. city average, all items:** the broadest national measure, available monthly since January 1913.

## 3. The applicable index for a month

For each month M, the **applicable index** A(M) is determined at Cutoff(M):

1. Let *k* be the most recent reference month, no later than M−2, for which BLS has published a value of the Series by Cutoff(M).
2. If *k* is later than the reference month used for A(M−1), then A(M) = I(*k*).
3. Otherwise (no newer value has been published), A(M) = A(M−1).

In normal operation *k* = M−2: for example, December's value uses October's CPI, which BLS normally publishes in mid-November, well before the November 25 cutoff.

For the first months of the series, where M−2 is before 1913-01, A(M) = I_base.

## 4. Target value

The **target** for month M is the Condor value on the last day of M:

```
T(M) = A(M) / I_base
```

Because the target is a ratio of index levels (not a chain of monthly percentage changes), Condor never drifts from the CPI. Whatever happens in individual months, on the last day of every month 1 Condor is worth what 1 dollar bought in January 1913, as measured by the applicable index.

## 5. Daily values

Within month M, Condor moves from the previous month's target to this month's target with constant daily compounding, as the UF does.

Let V₀ = T(M−1) (the unrounded value on the last day of the previous month; for January 1913, V₀ = 1). For day *d* of month M (d = 1, 2, …, D(M)):

```
V(M, d) = V₀ × ( T(M) / V₀ ) ^ ( d / D(M) )
```

So V(M, D(M)) = T(M) exactly.

**Consequences, all intended:**

- **No new data:** if A(M) = A(M−1), then T(M) = V₀ and Condor stays flat for the whole month.
- **Catch-up:** when data resumes, T(M) jumps to the newest index level, and the whole accumulated change is spread evenly across that month.
- **Deflation:** if the index falls, Condor falls. There is no floor.

### 5.1 Precision and rounding

- Internal values (T, V₀, V) MUST be computed in IEEE 754 double precision from the unrounded inputs. Rounded values MUST NOT be fed back into the calculation.
- Each daily value is **published rounded to 4 decimal places**, rounding half away from zero.
- **The published, rounded value is the official Condor value.** If a later recomputation on different hardware differs in the last digit, the published value stands.

## 6. Source data and revisions

- Condor records each value of the Series once, from the first successful retrieval of that value, and stores the raw source response with its retrieval time and SHA-256 hash.
- If BLS later publishes a different value for a reference month already recorded, the difference is **logged and disclosed, but not applied**. Published Condor values are never recalculated because of a source revision.
- If BLS later publishes a value for a month it had previously skipped (for example, October 2025), it is recorded but does not change any applicable index that has already been determined.
- If BLS changes the Series' base period, the specification will be amended with a new formula version that links the new base to the old one at an overlapping month, so Condor values stay continuous.

## 7. Publication and permanence

- The values for month M are fixed at Cutoff(M) and SHOULD be published before 00:00 on day 1 of M. Users can therefore normally see every value for the coming month about a week in advance.
- **Published values are permanent.** Once a daily value has been published, it MUST NOT be changed or deleted.

### 7.1 When Condor's own systems fail

The values for month M are defined by what **BLS** published by Cutoff(M), not by what Condor happened to retrieve in time. If Condor's systems fail (an outage, a failed fetch, a bug), the values for M are still computed from A(M) as defined in §3, and are published as soon as the failure is fixed, including any days that have already passed. No value is changed, because no value was published for those days. Users never absorb the cost of a Condor outage.

To use a value that Condor did not retrieve automatically, there MUST be evidence that BLS published it by Cutoff(M), such as the BLS news release and its release date, saved alongside the source data.

### 7.2 When BLS publishes late

If BLS publishes a value after Cutoff(M), it is not used for month M, even if it arrives before or during M. It is used for M+1, through the normal rule in §3.

Applying a late value in the middle of a month would mean changing values that were already published in advance, and advance certainty is the main reason a unit like this is useful: a payment due on a given date has a known amount weeks ahead. The cost of waiting is bounded: Condor lags the CPI by about one month's inflation for about one month, and the catch-up is automatic.

### 7.3 Reconstructed and published values

- **Launch date:** 2027-01-01, the first date whose value is published live under this specification. It is recorded once in the database and can never be changed.
- Values before the launch date are **reconstructed**: computed by this formula from the Series as retrieved at backfill time. BLS historical release dates are not reliably recorded, so the backfill assumes every value that exists in the Series was published before its cutoff. Months for which BLS published no value (for example, October 2025) are treated as missing.
- Values from the launch date onward are **published** and permanent.
- Every value is labeled `reconstructed` or `published` in all data files.
- If an error is ever found in the reconstruction, it may be corrected only under a new formula version, with the change disclosed. Published values are never changed.

## 8. Worked example (illustrative numbers)

Suppose I_base = 9.8, the November target was T(Nov) = 33.0000, and A(Dec) = I(Oct) = 326.536. November has 30 days, December has 31.

```
T(Dec)    = 326.536 / 9.8           = 33.3200
Dec 1     = 33.0000 × (33.3200/33.0000)^(1/31)
Dec 31    = 33.3200
```

If October's CPI had not been published by November 25, A(Dec) = A(Nov), T(Dec) = 33.0000, and Condor would stay at 33.0000 for all of December.

## 9. Real-world test: the 2025 shutdown

During the October–November 2025 federal government shutdown, BLS released September 2025 CPI on October 24 (late, but before the October 25 cutoff) and never published an October 2025 all-items index. Under this specification:

- **November 2025** uses September 2025 CPI (published before the cutoff, so no effect).
- **December 2025** would have used October 2025 CPI, which does not exist, so December holds flat.
- **January 2026** uses November 2025 CPI (published December 18), so the two months of inflation are caught up during January.

## 10. Operational rules (non-normative)

These describe how the reference implementation behaves; they are not part of the formula.

- Retrieve the Series daily after the 08:30 ET BLS release time, retrying until the cutoff.
- Before accepting a value: it must be positive, its reference month must be later than any recorded month, and the change from the previous recorded month must be within ±3% per month elapsed. Values that fail are held for manual review.
- Cross-check each new value against FRED series `CPIAUCNS`. A mismatch is held for manual review.
- If automated retrieval fails but BLS did publish before the cutoff, an operator records the value manually, with a saved copy of the source and evidence of the BLS release date (§7.1).
- Alert the operator if the expected value has not been retrieved within 3 days of the scheduled BLS release, so there is time to fix problems before the cutoff.

## 11. Data files

Each daily row includes: `date`, `condor` (4 decimals), `status` (`reconstructed` or `published`), `cpi_ref_month` (the reference month of A(M)), `cpi_value`, and `formula_version`.

Published data is dedicated to the public domain under CC0 1.0.
