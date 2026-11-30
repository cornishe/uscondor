/**
 * BLS Public Data API v2 (https://www.bls.gov/developers/).
 * Parsing is pure and tested; fetching lives in scripts.
 */
import type { Month } from "../engine/month.js";
import { formatMonth } from "../engine/month.js";

export const BLS_SERIES_ID = "CUUR0000SA0";
export const BLS_API_URL = "https://api.bls.gov/publicAPI/v2/timeseries/data/";
/** The v2 API returns at most 20 years per request for registered users. */
export const BLS_MAX_YEARS_PER_REQUEST = 20;

export interface BlsValue {
  refMonth: Month;
  value: number;
  footnotes: string[];
}

export interface BlsUnavailable {
  refMonth: Month;
  rawValue: string;
  footnotes: string[];
}

export interface BlsParseResult {
  values: BlsValue[];
  /** Months BLS lists but without a numeric value (e.g. October 2025). */
  unavailable: BlsUnavailable[];
  messages: string[];
}

interface BlsResponse {
  status?: string;
  message?: string[];
  Results?: {
    series?: {
      seriesID?: string;
      data?: { year?: string; period?: string; value?: string; footnotes?: { code?: string; text?: string }[] }[];
    }[];
  };
}

/** Year ranges for a backfill, each within the API's per-request limit. */
export function yearChunks(startYear: number, endYear: number): [number, number][] {
  const chunks: [number, number][] = [];
  for (let y = startYear; y <= endYear; y += BLS_MAX_YEARS_PER_REQUEST) {
    chunks.push([y, Math.min(y + BLS_MAX_YEARS_PER_REQUEST - 1, endYear)]);
  }
  return chunks;
}

/** Parse one BLS API response body. Throws if the request did not succeed. */
export function parseBlsResponse(body: string, seriesId = BLS_SERIES_ID): BlsParseResult {
  const json = JSON.parse(body) as BlsResponse;
  const messages = json.message ?? [];
  if (json.status !== "REQUEST_SUCCEEDED") {
    throw new Error(`BLS request failed: status=${json.status} ${messages.join("; ")}`);
  }
  const series = json.Results?.series?.find((s) => s.seriesID === seriesId);
  if (!series) throw new Error(`BLS response has no data for ${seriesId}`);

  const values: BlsValue[] = [];
  const unavailable: BlsUnavailable[] = [];
  for (const row of series.data ?? []) {
    const period = row.period ?? "";
    // Monthly periods are M01–M12; M13 is the annual average, S01–S03 semiannual.
    const m = /^M(0[1-9]|1[0-2])$/.exec(period);
    if (!m) continue;
    const refMonth = formatMonth(Number(row.year), Number(m[1]));
    const footnotes = (row.footnotes ?? []).map((f) => f.text ?? "").filter((t) => t.length > 0);
    const raw = (row.value ?? "").trim();
    const value = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
    if (Number.isFinite(value) && value > 0) values.push({ refMonth, value, footnotes });
    else unavailable.push({ refMonth, rawValue: raw, footnotes });
  }
  return { values, unavailable, messages };
}
