/**
 * Render the site locally from the committed backfill, for design review.
 * Usage: npx tsx scripts/preview-site.ts <outDir> [YYYY-MM-DD]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_MONTH, Series, applicableIndices, dailyValues, target } from "../src/engine/index.js";
import { buildSiteInput, siteFiles } from "../src/site/build.js";

const out = process.argv[2] ?? "/tmp/site";
const today = process.argv[3] ?? new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

const cpi = readFileSync("data/cpi/CUUR0000SA0.csv", "utf8")
  .trimEnd()
  .split("\n")
  .slice(1)
  .map((l) => {
    const [refMonth, value] = l.split(",");
    return { refMonth: refMonth!, value: Number(value) };
  });
const series = new Series(cpi);
const last = readFileSync("data/condor/daily.csv", "utf8").trimEnd().split("\n").at(-1)!.slice(0, 7);
const values = dailyValues(series, BASE_MONTH, last);
const periods = applicableIndices(series, last).map((a) => ({
  month: a.month,
  cpiRefMonth: a.refMonth,
  cpiValue: a.value,
  target: target(a, series),
}));

const input = buildSiteInput({
  today,
  generatedAt: new Date().toISOString(),
  environment: process.argv[4] ?? "production",
  launchDate: null,
  repoUrl: "https://github.com/cornishe/uscondor",
  daily: values.map((v) => ({ ...v, status: "reconstructed" as const })),
  periods,
  revisions: [],
});
mkdirSync(join(out, "data"), { recursive: true });
for (const f of await siteFiles(input, values.map((v) => ({ ...v, status: "reconstructed" as const })))) {
  writeFileSync(join(out, f.key), f.body);
}
console.log(`Wrote ${out}/index.html for ${today}`);
