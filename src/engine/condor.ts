/**
 * Condor calculation engine: a pure implementation of SPEC.md, formula version 1.
 *
 * No I/O, no clock, no time zones. Inputs are the recorded CPI observations;
 * outputs are the applicable index per month and the daily Condor values.
 */
import {
  type DateStr,
  type Month,
  addMonths,
  compareMonths,
  cutoffDate,
  dateOf,
  daysInMonth,
  isValidDate,
  parseMonth,
} from "./month.js";
import { roundPublished } from "./round.js";

export const FORMULA_VERSION = 1;
/** First month of the Series and of Condor (SPEC §1). */
export const BASE_MONTH: Month = "1913-01";

/** One recorded value of the Series (SPEC §6). */
export interface Observation {
  /** CPI reference month, e.g. "2025-09". */
  refMonth: Month;
  /** Index value as recorded, e.g. 324.8. */
  value: number;
  /**
   * Date BLS published the value (America/New_York), "YYYY-MM-DD".
   * Omitted for backfilled history, where the value is assumed to have been
   * published before every cutoff that could use it (SPEC §7.3).
   */
  releaseDate?: DateStr;
}

/** A(M) together with where it came from. */
export interface Applicable {
  month: Month;
  refMonth: Month;
  value: number;
}

export interface DailyValue {
  date: DateStr;
  /** Unrounded value, for internal use only (SPEC §5.1). */
  raw: number;
  /** Official published value, 4 decimals. */
  condor: string;
  month: Month;
  cpiRefMonth: Month;
  cpiValue: number;
  formulaVersion: number;
}

/** Validated, ordered set of recorded observations. */
export class Series {
  private readonly byMonth = new Map<Month, Observation>();
  readonly base: Observation;

  constructor(observations: readonly Observation[]) {
    for (const o of observations) {
      parseMonth(o.refMonth);
      if (!Number.isFinite(o.value) || o.value <= 0) {
        throw new Error(`Invalid CPI value for ${o.refMonth}: ${o.value}`);
      }
      if (o.releaseDate !== undefined && !isValidDate(o.releaseDate)) {
        throw new Error(`Invalid release date for ${o.refMonth}: ${o.releaseDate}`);
      }
      if (compareMonths(o.refMonth, BASE_MONTH) < 0) {
        throw new Error(`Observation ${o.refMonth} is before the base month ${BASE_MONTH}`);
      }
      // SPEC §6: each reference month is recorded exactly once. Revisions are the
      // storage layer's concern and must never reach the engine as duplicates.
      if (this.byMonth.has(o.refMonth)) {
        throw new Error(`Duplicate observation for ${o.refMonth}`);
      }
      this.byMonth.set(o.refMonth, o);
    }
    const base = this.byMonth.get(BASE_MONTH);
    if (!base) throw new Error(`Missing base observation ${BASE_MONTH}`);
    this.base = base;
  }

  get(refMonth: Month): Observation | undefined {
    return this.byMonth.get(refMonth);
  }

  /** Latest recorded reference month (whatever its release date). */
  latestRefMonth(): Month {
    let latest = BASE_MONTH;
    for (const m of this.byMonth.keys()) if (compareMonths(m, latest) > 0) latest = m;
    return latest;
  }

  /** True if the observation was published by Cutoff(M) (SPEC §3, §7.1, §7.2). */
  static publishedBy(o: Observation, cutoff: DateStr): boolean {
    return o.releaseDate === undefined || o.releaseDate <= cutoff;
  }
}

/**
 * Applicable index A(M) for every month from BASE_MONTH through `through`
 * (SPEC §3). Computed sequentially because A(M) depends on A(M−1).
 */
export function applicableIndices(series: Series, through: Month): Applicable[] {
  if (compareMonths(through, BASE_MONTH) < 0) throw new Error(`Month ${through} is before ${BASE_MONTH}`);

  const result: Applicable[] = [];
  let prevRef: Month = BASE_MONTH;
  let prevValue = series.base.value;

  for (let m = BASE_MONTH; compareMonths(m, through) <= 0; m = addMonths(m, 1)) {
    const latestAllowed = addMonths(m, -2);
    const cutoff = cutoffDate(m);

    // Step 1: most recent reference month ≤ M−2 published by Cutoff(M).
    // Only months later than the one already in use can change anything (step 2).
    let chosen: Observation | undefined;
    for (let k = latestAllowed; compareMonths(k, prevRef) > 0; k = addMonths(k, -1)) {
      const o = series.get(k);
      if (o && Series.publishedBy(o, cutoff)) {
        chosen = o;
        break;
      }
    }
    if (chosen) {
      prevRef = chosen.refMonth;
      prevValue = chosen.value;
    }
    // Step 3 (and the pre-1913 case): otherwise A(M) = A(M−1), which starts at I_base.
    result.push({ month: m, refMonth: prevRef, value: prevValue });
  }
  return result;
}

/** T(M) = A(M) / I_base (SPEC §4). */
export function target(applicable: Applicable, series: Series): number {
  return applicable.value / series.base.value;
}

/**
 * Daily values for every date in [from, through] (months, inclusive), SPEC §5.
 * The calculation always starts from 1913-01 so the result never depends on
 * where the caller starts; earlier months are computed and dropped.
 */
export function dailyValues(series: Series, from: Month, through: Month): DailyValue[] {
  if (compareMonths(from, through) > 0) throw new Error(`from ${from} is after through ${through}`);
  const applicable = applicableIndices(series, through);
  const out: DailyValue[] = [];

  let v0 = 1; // V₀ for January 1913.
  for (const a of applicable) {
    const t = target(a, series);
    if (compareMonths(a.month, from) >= 0) {
      const days = daysInMonth(a.month);
      for (let d = 1; d <= days; d++) {
        // Last day is exactly T(M); avoids any floating-point residue at the anchor.
        const raw = d === days ? t : v0 * Math.pow(t / v0, d / days);
        out.push({
          date: dateOf(a.month, d),
          raw,
          condor: roundPublished(raw),
          month: a.month,
          cpiRefMonth: a.refMonth,
          cpiValue: a.value,
          formulaVersion: FORMULA_VERSION,
        });
      }
    }
    v0 = t;
  }
  return out;
}

/** Condor value for a single date. */
export function valueOn(series: Series, date: DateStr): DailyValue {
  if (!isValidDate(date)) throw new Error(`Invalid date: ${date}`);
  const month = date.slice(0, 7);
  const day = Number(date.slice(8, 10));
  const values = dailyValues(series, month, month);
  return values[day - 1]!;
}
