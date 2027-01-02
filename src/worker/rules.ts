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

/**
 * Waits before each further try of a failed request, in milliseconds. Brief
 * outages clear in seconds. A 429 means the source is throttling us, which on
 * CPI release mornings lasted longer than the short waits allowed (2026-12-10),
 * so a 429 from a source we must have (BLS) waits longer: about 7 minutes in
 * all, well inside the 15 minutes a cron run may take. FRED is only a
 * cross-check, so it keeps the short waits and cannot use up that time.
 */
const SHORT_WAITS = [2_000, 8_000];
const THROTTLED_WAITS = [15_000, 45_000, 120_000, 240_000];
const MAX_RETRY_AFTER = 120_000; // Worst case with Retry-After: 10 minutes in all.

/**
 * How long to wait before the next try, or null to give up. `failures` counts
 * the tries that have failed so far (1 after the first). `retryAfter` is the
 * response's Retry-After header in seconds, honoured up to two minutes.
 */
export function retryDelay(
  failures: number,
  status: number | null,
  retryAfter: string | null = null,
  patientOn429 = true,
): number | null {
  const throttled = status === 429 && patientOn429;
  const waits = throttled ? THROTTLED_WAITS : SHORT_WAITS;
  const wait = waits[failures - 1];
  if (wait === undefined) return null;
  if (!throttled) return wait;
  const asked = retryAfter !== null && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter.trim()) * 1000 : 0;
  return Math.max(wait, Math.min(asked, MAX_RETRY_AFTER));
}

/** The Worker's own BLS pulls, in UTC (see the crons in wrangler.toml). */
const PULL_TIMES_UTC: Record<string, [number, number][]> = {
  production: [[13, 45], [18, 45]],
  staging: [[13, 50]],
};

/** When the Worker next pulls from BLS after `now`, for the alert email. The operator is in Mountain time. */
export function nextPullText(environment: string, now: Date): string {
  const times = PULL_TIMES_UTC[environment === "production" ? "production" : "staging"]!;
  const next = [0, 1]
    .flatMap((d) => times.map(([h, m]) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + d, h, m)))
    .find((t) => t > now.getTime())!;
  const when = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Boise",
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
  })
    .format(next)
    .replace(/\s/g, " "); // newer ICU puts a narrow no-break space before AM/PM
  return `the next try is ${when} Mountain`;
}

/**
 * The New York day that ended without a successful BLS pull, or null. Checked
 * by the just-after-midnight run, so a backup pull that was started but never
 * ran or never reported back is noticed the same night.
 */
export function missedPullDay(lastSuccessfulPullDate: DateStr | null, today: DateStr): DateStr | null {
  return afterOutage(lastSuccessfulPullDate, today) ? previousDate(today) : null;
}

async function sha256Bytes(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/**
 * Whether an Authorization header carries the secret as a bearer token.
 * Compares digests in constant time, so the answer leaks nothing through timing.
 */
export async function tokenMatches(header: string | null, secret: string | undefined): Promise<boolean> {
  if (!secret || !header?.startsWith("Bearer ")) return false;
  const [a, b] = await Promise.all([sha256Bytes(header.slice(7)), sha256Bytes(secret)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
