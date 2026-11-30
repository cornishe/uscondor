/**
 * One-off backfill (Phase 3). Fetches the full CPI-U history from BLS, the FRED
 * copy for cross-checking, saves every raw response with its SHA-256 hash, and
 * computes the reconstructed Condor history.
 *
 * Usage: BLS_API_KEY=... FRED_API_KEY=... npx tsx scripts/backfill.ts [startYear]
 * Runs in GitHub Actions (see .github/workflows/backfill.yml).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BASE_MONTH,
  FORMULA_VERSION,
  type Month,
  Series,
  addMonths,
  compareMonths,
  cutoffDate,
  dailyValues,
} from "../src/engine/index.js";
import { cpiCsv, dailyCsv, monthlyCsv, yearlyCsv } from "../src/output/csv.js";
import { BLS_API_URL, BLS_SERIES_ID, type BlsValue, parseBlsResponse, yearChunks } from "../src/sources/bls.js";
import { FRED_API_URL, FRED_SERIES_ID, crossCheck, fredUrl, parseFredResponse } from "../src/sources/fred.js";

const USER_AGENT = "uscondor-backfill (+https://github.com/cornishe/uscondor)";
const DATA_DIR = "data";

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Today's date in America/New_York, "YYYY-MM-DD" (SPEC §1). */
function todayNewYork(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
}

async function fetchWithRetry(url: string, init: RequestInit, label: string): Promise<{ status: number; body: string }> {
  const delays = [0, 5_000, 15_000, 45_000];
  let lastError: unknown;
  for (const delay of delays) {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
      const body = await res.text();
      if (res.ok) return { status: res.status, body };
      lastError = new Error(`${label}: HTTP ${res.status}`);
    } catch (e) {
      lastError = e;
    }
    console.warn(`${label}: attempt failed: ${String(lastError)}`);
  }
  throw lastError;
}

interface ManifestEntry {
  file: string;
  source: string;
  request: string;
  fetchedAt: string;
  httpStatus: number;
  sha256: string;
  bytes: number;
}

async function main(): Promise<void> {
  const blsKey = env("BLS_API_KEY");
  const fredKey = env("FRED_API_KEY");
  const startYear = Number(process.argv[2] ?? "1913");
  const today = todayNewYork();
  const endYear = Number(today.slice(0, 4));
  const runId = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const rawDir = join(DATA_DIR, "raw", runId);
  mkdirSync(rawDir, { recursive: true });
  const manifest: ManifestEntry[] = [];

  // 1. BLS, in 20-year chunks.
  const blsValues: BlsValue[] = [];
  const unavailable: { refMonth: Month; rawValue: string; footnotes: string[] }[] = [];
  const blsMessages: string[] = [];
  for (const [from, to] of yearChunks(startYear, endYear)) {
    const label = `BLS ${from}-${to}`;
    const payload = { seriesid: [BLS_SERIES_ID], startyear: String(from), endyear: String(to), registrationkey: blsKey };
    const fetchedAt = new Date().toISOString();
    const { status, body } = await fetchWithRetry(
      BLS_API_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
        body: JSON.stringify(payload),
      },
      label,
    );
    const file = `bls-${BLS_SERIES_ID}-${from}-${to}.json`;
    writeFileSync(join(rawDir, file), body);
    manifest.push({
      file,
      source: "BLS",
      request: `POST ${BLS_API_URL} seriesid=${BLS_SERIES_ID} startyear=${from} endyear=${to}`,
      fetchedAt,
      httpStatus: status,
      sha256: sha256(body),
      bytes: Buffer.byteLength(body),
    });
    const parsed = parseBlsResponse(body);
    blsValues.push(...parsed.values);
    unavailable.push(...parsed.unavailable);
    blsMessages.push(...parsed.messages.map((m) => `${label}: ${m}`));
    console.log(`${label}: ${parsed.values.length} values, ${parsed.unavailable.length} unavailable`);
    await new Promise((r) => setTimeout(r, 1_000));
  }
  blsValues.sort((a, b) => compareMonths(a.refMonth, b.refMonth));

  // 2. FRED, one request.
  const fredFetchedAt = new Date().toISOString();
  const fred = await fetchWithRetry(fredUrl(fredKey), { headers: { "User-Agent": USER_AGENT } }, "FRED");
  const fredFile = `fred-${FRED_SERIES_ID}.json`;
  writeFileSync(join(rawDir, fredFile), fred.body);
  manifest.push({
    file: fredFile,
    source: "FRED",
    request: `GET ${FRED_API_URL}?series_id=${FRED_SERIES_ID}&file_type=json`,
    fetchedAt: fredFetchedAt,
    httpStatus: fred.status,
    sha256: sha256(fred.body),
    bytes: Buffer.byteLength(fred.body),
  });
  const fredValues = parseFredResponse(fred.body);
  writeFileSync(join(rawDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  // 3. Compute. Backfill assumes every existing value was published on time (SPEC §7.3).
  const series = new Series(blsValues.map((v) => ({ refMonth: v.refMonth, value: v.value })));
  const latestRef = series.latestRefMonth();
  const candidate = addMonths(latestRef, 2);
  const through = today > cutoffDate(candidate) ? candidate : addMonths(latestRef, 1);
  const values = dailyValues(series, BASE_MONTH, through);

  mkdirSync(join(DATA_DIR, "cpi"), { recursive: true });
  mkdirSync(join(DATA_DIR, "condor"), { recursive: true });
  writeFileSync(join(DATA_DIR, "cpi", `${BLS_SERIES_ID}.csv`), cpiCsv(blsValues));
  writeFileSync(join(DATA_DIR, "condor", "daily.csv"), dailyCsv(values));
  writeFileSync(join(DATA_DIR, "condor", "monthly.csv"), monthlyCsv(values));
  writeFileSync(join(DATA_DIR, "condor", "yearly.csv"), yearlyCsv(values));

  // 4. Report.
  const missing: Month[] = [];
  for (let m = BASE_MONTH; compareMonths(m, latestRef) <= 0; m = addMonths(m, 1)) if (!series.get(m)) missing.push(m);
  const bigMoves: string[] = [];
  for (let i = 1; i < blsValues.length; i++) {
    const a = blsValues[i - 1]!;
    const b = blsValues[i]!;
    const gap = compareMonths(b.refMonth, a.refMonth);
    const change = b.value / a.value - 1;
    if (Math.abs(change) > 0.03 * gap) {
      bigMoves.push(`| ${a.refMonth} → ${b.refMonth} | ${a.value} → ${b.value} | ${(change * 100).toFixed(2)}% |`);
    }
  }
  const check = crossCheck(blsValues, fredValues);
  const todayValue = values.find((v) => v.date === today);
  const lastValue = values[values.length - 1]!;

  const report = `# Backfill report

- **Run:** ${runId} (New York date ${today})
- **Formula version:** ${FORMULA_VERSION}
- **Series:** ${BLS_SERIES_ID}, ${blsValues.length} monthly values from ${blsValues[0]?.refMonth} to ${latestRef}
- **Condor computed:** ${values[0]?.date} to ${lastValue.date} (${values.length} days)
- **Condor today (${today}):** ${todayValue ? todayValue.condor : "not computed"}
- **Condor on ${lastValue.date}:** ${lastValue.condor} (uses CPI ${lastValue.cpiRefMonth} = ${lastValue.cpiValue})
- **$1 today in January-1913 dollars:** ${todayValue ? (1 / todayValue.raw).toFixed(4) : "n/a"}

## Missing months (no value in the Series)

${missing.length ? missing.map((m) => `- ${m}`).join("\n") : "None."}

## Months BLS listed without a numeric value

${unavailable.length ? unavailable.map((u) => `- ${u.refMonth}: \`${u.rawValue || "(empty)"}\` ${u.footnotes.join("; ")}`).join("\n") : "None."}

## Month-over-month moves larger than 3% per month

These are reported for review, not rejected. The ±3% rule in SPEC §10 applies to live operation.

${bigMoves.length ? "| Months | Index | Change |\n|---|---|---|\n" + bigMoves.join("\n") : "None."}

## Cross-check against FRED ${FRED_SERIES_ID}

- Matched exactly: ${check.matched}
- Mismatches: ${check.mismatches.length}${check.mismatches.length ? "\n" + check.mismatches.map((x) => `  - ${x.refMonth}: BLS ${x.bls}, FRED ${x.fred}`).join("\n") : ""}
- Only in BLS: ${check.onlyInBls.join(", ") || "none"}
- Only in FRED: ${check.onlyInFred.join(", ") || "none"}

## BLS API messages

${blsMessages.length ? blsMessages.map((m) => `- ${m}`).join("\n") : "None."}

## Raw sources

Saved in \`${rawDir}/\`, with SHA-256 hashes in \`manifest.json\`.
`;
  writeFileSync(join(DATA_DIR, "BACKFILL_REPORT.md"), report);

  // 5. Never commit a key: scan everything written.
  const scan = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) scan(p);
      else {
        const text = readFileSync(p, "utf8");
        if (text.includes(blsKey) || text.includes(fredKey)) {
          rmSync(DATA_DIR, { recursive: true, force: true });
          throw new Error(`API key found in ${p}; output deleted`);
        }
      }
    }
  };
  scan(DATA_DIR);

  console.log(report);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
