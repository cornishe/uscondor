/**
 * Turns stored values into the site's files. Shared by the Worker and the
 * local preview script, so both produce the same output.
 */
import type { DailyValue } from "../engine/condor.js";
import { roundPublished } from "../engine/round.js";
import { dailyCsv, monthlyCsv, yearlyCsv } from "../output/csv.js";
import { type DayRow, type MonthRow, type Revision, type SiteInput, latestJson, renderPage } from "./render.js";

export interface PeriodRow {
  month: string;
  cpiRefMonth: string;
  cpiValue: number;
  target: number;
}

export interface BuildArgs {
  today: string;
  generatedAt: string;
  environment: string;
  launchDate: string | null;
  repoUrl: string;
  /** At least: 31 days before today through the last published date, plus every January 1. Repeated dates are fine. */
  daily: Pick<DailyValue, "date" | "condor" | "raw">[];
  periods: PeriodRow[];
  revisions: Revision[];
  /** Public Turnstile site key; the contact form is shown only when set. */
  turnstileSiteKey?: string | undefined;
}

export function buildSiteInput(a: BuildArgs): SiteInput {
  const from = new Date(`${a.today}T12:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 31);
  const start = from.toISOString().slice(0, 10);
  // The launch date decides, as in the CSVs, not the stored row: the launch month
  // is stored before the launch date is set, and stored rows can't be changed.
  const status = (d: string): DayRow["status"] => (a.launchDate !== null && d >= a.launchDate ? "published" : "reconstructed");
  // In January the callers' two queries (every January 1, and recent days) both return this year's January 1.
  const daily = [...new Map(a.daily.map((d) => [d.date, d])).values()].sort((x, y) => (x.date < y.date ? -1 : 1));
  const months: MonthRow[] = a.periods.map((p) => ({
    month: p.month,
    raw: p.target,
    condor: roundPublished(p.target),
    cpiRefMonth: p.cpiRefMonth,
    cpiValue: p.cpiValue,
    status: status(`${p.month}-01`),
  }));
  return {
    today: a.today,
    generatedAt: a.generatedAt,
    environment: a.environment,
    launchDate: a.launchDate,
    repoUrl: a.repoUrl,
    days: daily.filter((d) => d.date >= start).map((d) => ({ date: d.date, condor: d.condor, raw: d.raw, status: status(d.date) })),
    months,
    years: daily
      .filter((d) => d.date.endsWith("-01-01") && d.date <= a.today)
      .map((d) => ({ year: Number(d.date.slice(0, 4)), condor: d.condor, raw: d.raw })),
    revisions: a.revisions,
    contact: a.turnstileSiteKey ? { turnstileSiteKey: a.turnstileSiteKey } : null,
  };
}

export interface SiteFile {
  key: string;
  body: string;
  contentType: string;
  cacheControl: string;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The files to write. CSVs (and their checksums) only when `fullDaily` is given,
 * which the Worker does when a month was published or a file is missing.
 */
export async function siteFiles(input: SiteInput, fullDaily: DailyValue[] | null): Promise<SiteFile[]> {
  // Short cache: the page changes at least daily. Cloudflare does not cache HTML or JSON by
  // default, so docs/OPERATIONS.md sets up a Cache Rule that honours this header.
  const page = "public, max-age=300";
  const files: SiteFile[] = [
    { key: "index.html", body: renderPage(input), contentType: "text/html; charset=utf-8", cacheControl: page },
    {
      key: "data/latest.json",
      body: JSON.stringify(latestJson(input), null, 2) + "\n",
      contentType: "application/json; charset=utf-8",
      cacheControl: page,
    },
  ];
  if (fullDaily) {
    const launch = input.launchDate ?? undefined;
    const csvs = [
      { key: "data/daily.csv", body: dailyCsv(fullDaily, launch) },
      { key: "data/monthly.csv", body: monthlyCsv(fullDaily, launch) },
      { key: "data/yearly.csv", body: yearlyCsv(fullDaily, launch) },
    ];
    const sums = await Promise.all(csvs.map(async (c) => `${await sha256(c.body)}  ${c.key.slice(5)}`));
    for (const c of csvs) files.push({ ...c, contentType: "text/csv; charset=utf-8", cacheControl: "public, max-age=3600" });
    files.push({
      key: "data/checksums.txt",
      body: sums.join("\n") + "\n",
      contentType: "text/plain; charset=utf-8",
      cacheControl: "public, max-age=3600",
    });
  }
  return files;
}
