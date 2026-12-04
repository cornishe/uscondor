/**
 * Pure decision rules for the daily job, kept separate so they can be tested
 * without Cloudflare. See SPEC §3, §6, §7 and §10.
 */
import { type DateStr, type Month, addMonths, compareMonths, cutoffDate } from "../engine/month.js";

/** Calendar date in America/New_York (SPEC §1). */
export function newYorkDate(at: Date): DateStr {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(at);
}

export function previousDate(d: DateStr): DateStr {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

/**
 * Reasons a newly seen CPI value must wait for a person (SPEC §10).
 * An empty list means it can be recorded automatically.
 */
export function reviewReasons(
  latest: { refMonth: Month; value: number },
  next: { refMonth: Month; value: number },
): string[] {
  const reasons: string[] = [];
  const gap = compareMonths(next.refMonth, latest.refMonth);
  if (gap < 1) throw new Error(`${next.refMonth} is not newer than ${latest.refMonth}`);
  if (!(next.value > 0)) reasons.push(`value ${next.value} is not positive`);
  if (gap > 1) reasons.push(`skips ${gap - 1} month(s) after ${latest.refMonth}`);
  const change = next.value / latest.value - 1;
  if (Math.abs(change) > 0.03 * gap) {
    reasons.push(`moves ${(change * 100).toFixed(2)}% from ${latest.refMonth}, more than 3% per month`);
  }
  return reasons;
}

/**
 * Months whose values can be fixed now: every month after `lastPublished`
 * whose cutoff (the 25th of the previous month, end of day) has passed.
 */
export function monthsDue(lastPublished: Month, today: DateStr): Month[] {
  const due: Month[] = [];
  for (let m = addMonths(lastPublished, 1); today > cutoffDate(m); m = addMonths(m, 1)) due.push(m);
  return due;
}

/** True if a BLS value first seen `today` must be checked by a person because Condor was down (SPEC §7.1). */
export function afterOutage(lastSuccessfulPullDate: DateStr | null, today: DateStr): boolean {
  if (lastSuccessfulPullDate === null) return false;
  return lastSuccessfulPullDate < previousDate(today);
}

/**
 * The previous month's CPI is normally out by mid-month. Flag it from the 18th
 * so there is time before the 25th cutoff (SPEC §10).
 */
export function overdueRefMonth(latestRecorded: Month, today: DateStr): Month | null {
  const expected = addMonths(today.slice(0, 7), -1);
  if (Number(today.slice(8, 10)) < 18) return null;
  return compareMonths(latestRecorded, expected) < 0 ? expected : null;
}

/**
 * How loudly to report a failed BLS pull. BLS's API has brief outages, and the
 * job runs twice a day, so one failure only needs a person when nothing has
 * succeeded today and no retry is left, or when pulls have failed for days.
 */
export function blsFailureSeverity(
  lastSuccessfulPullDate: DateStr | null,
  today: DateStr,
  retryLaterToday: boolean,
): "note" | "problem" {
  if (lastSuccessfulPullDate === today) return "note";
  if (retryLaterToday && lastSuccessfulPullDate !== null && lastSuccessfulPullDate >= previousDate(today)) return "note";
  return "problem";
}
