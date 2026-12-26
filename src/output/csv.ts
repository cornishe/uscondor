/**
 * Data file rendering (SPEC §11). Pure functions from engine output to CSV text.
 */
import type { DailyValue } from "../engine/condor.js";

export type Status = "reconstructed" | "published";

/** Status for a date given the launch date (SPEC §7.3). No launch date yet = all reconstructed. */
export function statusFor(date: string, launchDate: string | undefined): Status {
  return launchDate !== undefined && date >= launchDate ? "published" : "reconstructed";
}

export function dailyCsv(values: DailyValue[], launchDate?: string): string {
  const lines = ["date,condor,status,cpi_ref_month,cpi_value,formula_version"];
  for (const v of values) {
    lines.push(
      [v.date, v.condor, statusFor(v.date, launchDate), v.cpiRefMonth, v.cpiValue, v.formulaVersion].join(","),
    );
  }
  return lines.join("\n") + "\n";
}

/** One row per month: first-day and last-day values. */
export function monthlyCsv(values: DailyValue[], launchDate?: string): string {
  const lines = ["month,condor_first_day,condor_last_day,status_last_day,cpi_ref_month,cpi_value,formula_version"];
  const byMonth = new Map<string, DailyValue[]>();
  for (const v of values) {
    const list = byMonth.get(v.month) ?? [];
    list.push(v);
    byMonth.set(v.month, list);
  }
  for (const [month, days] of byMonth) {
    const first = days[0]!;
    const last = days[days.length - 1]!;
    lines.push(
      [
        month,
        first.condor,
        last.condor,
        statusFor(last.date, launchDate),
        last.cpiRefMonth,
        last.cpiValue,
        last.formulaVersion,
      ].join(","),
    );
  }
  return lines.join("\n") + "\n";
}

/** One row per year: the January 1 value, and what $1 on that date buys in January-1913 dollars. */
export function yearlyCsv(values: DailyValue[], launchDate?: string): string {
  const lines = ["year,condor_jan_1,usd_in_1913_dollars,status"];
  for (const v of values) {
    if (!v.date.endsWith("-01-01")) continue;
    lines.push([v.date.slice(0, 4), v.condor, (1 / v.raw).toFixed(4), statusFor(v.date, launchDate)].join(","));
  }
  return lines.join("\n") + "\n";
}

export function cpiCsv(rows: { refMonth: string; value: number; footnotes: string[] }[]): string {
  const lines = ["ref_month,value,footnotes"];
  for (const r of rows) {
    const notes = r.footnotes.join(" | ").replaceAll('"', '""');
    lines.push(`${r.refMonth},${r.value},"${notes}"`);
  }
  return lines.join("\n") + "\n";
}
