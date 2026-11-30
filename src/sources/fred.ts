/**
 * FRED (St. Louis Fed) copy of the same series, used only as a cross-check.
 */
import type { Month } from "../engine/month.js";

export const FRED_SERIES_ID = "CPIAUCNS";
export const FRED_API_URL = "https://api.stlouisfed.org/fred/series/observations";

export interface FredValue {
  refMonth: Month;
  value: number;
}

interface FredResponse {
  observations?: { date?: string; value?: string }[];
  error_message?: string;
}

export function fredUrl(apiKey: string): string {
  const u = new URL(FRED_API_URL);
  u.searchParams.set("series_id", FRED_SERIES_ID);
  u.searchParams.set("file_type", "json");
  u.searchParams.set("api_key", apiKey);
  return u.toString();
}

/** Parse a FRED observations response. FRED writes missing values as ".". */
export function parseFredResponse(body: string): FredValue[] {
  const json = JSON.parse(body) as FredResponse;
  if (json.error_message) throw new Error(`FRED request failed: ${json.error_message}`);
  if (!json.observations) throw new Error("FRED response has no observations");
  const out: FredValue[] = [];
  for (const o of json.observations) {
    const m = /^(\d{4}-\d{2})-01$/.exec(o.date ?? "");
    const raw = (o.value ?? "").trim();
    if (!m || !/^\d+(\.\d+)?$/.test(raw)) continue;
    out.push({ refMonth: m[1]!, value: Number(raw) });
  }
  return out;
}

export interface CrossCheck {
  matched: number;
  mismatches: { refMonth: Month; bls: number; fred: number }[];
  onlyInBls: Month[];
  onlyInFred: Month[];
}

/** Compare BLS and FRED values month by month (numeric equality). */
export function crossCheck(bls: { refMonth: Month; value: number }[], fred: FredValue[]): CrossCheck {
  const f = new Map(fred.map((x) => [x.refMonth, x.value]));
  const b = new Map(bls.map((x) => [x.refMonth, x.value]));
  const result: CrossCheck = { matched: 0, mismatches: [], onlyInBls: [], onlyInFred: [] };
  for (const [m, v] of b) {
    const fv = f.get(m);
    if (fv === undefined) result.onlyInBls.push(m);
    else if (fv === v) result.matched++;
    else result.mismatches.push({ refMonth: m, bls: v, fred: fv });
  }
  for (const m of f.keys()) if (!b.has(m)) result.onlyInFred.push(m);
  result.onlyInBls.sort();
  result.onlyInFred.sort();
  result.mismatches.sort((x, y) => (x.refMonth < y.refMonth ? -1 : 1));
  return result;
}
