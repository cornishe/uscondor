/**
 * Builds the public site from D1 and writes it to the SITE bucket (Phase 6).
 * Users only ever download these static files; they never cause a D1 query.
 */
import type { DailyValue } from "../engine/condor.js";
import { buildSiteInput, siteFiles } from "../site/build.js";
import type { Env } from "./job.js";
import { newYorkDate } from "./rules.js";

export const REPO_URL = "https://github.com/cornishe/uscondor";

type Status = "reconstructed" | "published";

/** Change this when the CSV columns change, so the next run rewrites the files. */
const CSV_FORMAT = "f2";

/** Returns a description of what was written. Throws if the site cannot be built. */
export async function publishSite(env: Env, now: Date): Promise<string> {
  const today = newYorkDate(now);
  const from = new Date(`${today}T12:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 31);

  const years: string[] = [];
  for (let y = 1913; y <= Number(today.slice(0, 4)); y++) years.push(`${y}-01-01`);

  const [recent, jan1, periods, revisions, launch, csvThrough] = await env.DB.batch([
    env.DB.prepare("SELECT date, condor, raw, status FROM daily_values WHERE date >= ?1 ORDER BY date").bind(
      from.toISOString().slice(0, 10),
    ),
    // Primary-key lookups, so this reads ~114 rows rather than the whole table.
    // D1 allows 100 bound parameters, so the dates (generated above, never user input) are inlined.
    env.DB.prepare(
      `SELECT date, condor, raw, status FROM daily_values WHERE date IN (${years.map((y) => `'${y}'`).join(",")}) ORDER BY date`,
    ),
    env.DB.prepare("SELECT month, cpi_ref_month, cpi_value, target FROM periods ORDER BY month"),
    env.DB.prepare("SELECT ref_month, old_value, new_value, detected_at FROM cpi_revisions ORDER BY id"),
    env.DB.prepare("SELECT value FROM state WHERE key = 'launch_date'"),
    env.DB.prepare("SELECT value FROM state WHERE key = 'site_csv_through'"),
  ]);

  type DayDb = { date: string; condor: string; raw: number; status: Status };
  const days = [...(jan1!.results as DayDb[]), ...(recent!.results as DayDb[])];
  if (!days.some((d) => d.date === today)) {
    throw new Error(`No Condor value for ${today} yet, so the site was not updated (is publishing on hold?)`);
  }
  const periodRows = (periods!.results as { month: string; cpi_ref_month: string; cpi_value: number; target: number }[]).map(
    (p) => ({ month: p.month, cpiRefMonth: p.cpi_ref_month, cpiValue: p.cpi_value, target: p.target }),
  );
  const lastMonth = periodRows.at(-1)!.month;
  const launchDate = (launch!.results[0] as { value: string } | undefined)?.value ?? null;

  const input = buildSiteInput({
    today,
    generatedAt: now.toISOString(),
    environment: env.ENVIRONMENT,
    launchDate,
    repoUrl: REPO_URL,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY,
    daily: days,
    periods: periodRows,
    revisions: (revisions!.results as { ref_month: string; old_value: number; new_value: number; detected_at: string }[]).map(
      (r) => ({ refMonth: r.ref_month, oldValue: r.old_value, newValue: r.new_value, detectedAt: r.detected_at }),
    ),
  });

  // CSVs only change when a month is published, the launch date is set or their
  // format changes, so rebuild them only then, or if they are missing.
  const csvKey = `${lastMonth} ${launchDate ?? "-"} ${CSV_FORMAT}`;
  const stored = (csvThrough!.results[0] as { value: string } | undefined)?.value;
  const missing = (await env.SITE.head("data/checksums.txt")) === null;
  let full: DailyValue[] | null = null;
  if (stored !== csvKey || missing) {
    const { results } = await env.DB.prepare(
      "SELECT d.date, d.month, d.condor, d.raw, d.status, d.formula_version, p.cpi_ref_month, p.cpi_value " +
        "FROM daily_values d JOIN periods p ON p.month = d.month ORDER BY d.date",
    ).all<{
      date: string;
      month: string;
      condor: string;
      raw: number;
      formula_version: number;
      cpi_ref_month: string;
      cpi_value: number;
    }>();
    full = results.map((r) => ({
      date: r.date,
      month: r.month,
      condor: r.condor,
      raw: r.raw,
      cpiRefMonth: r.cpi_ref_month,
      cpiValue: r.cpi_value,
      formulaVersion: r.formula_version,
    }));
  }

  const files = await siteFiles(input, full);
  for (const f of files) {
    await env.SITE.put(f.key, f.body, { httpMetadata: { contentType: f.contentType, cacheControl: f.cacheControl } });
  }
  if (full) {
    await env.DB.prepare(
      "INSERT INTO state (key, value, updated_at) VALUES ('site_csv_through', ?1, ?2) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
      .bind(csvKey, now.toISOString())
      .run();
  }
  return `Site updated: ${files.map((f) => f.key).join(", ")}`;
}
