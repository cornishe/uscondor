/**
 * Rebuild index.html and data/latest.json from query results exported by the
 * `rebuild-site` workflow (wrangler d1 execute --json), using the same code as
 * the Worker. CSVs are untouched: they only change when a month is published.
 *
 * Usage: npx tsx scripts/rebuild-site.ts <queryDir> <outDir> <environment>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildSiteInput, siteFiles } from "../src/site/build.js";

const [queryDir, outDir, environment] = process.argv.slice(2) as [string, string, string];
/** The public Turnstile site key from wrangler.toml, so a rebuild keeps the contact form the Worker would show. */
function turnstileSiteKey(env: string): string | undefined {
  const toml = readFileSync("wrangler.toml", "utf8");
  const section = env === "production" ? "[vars]" : `[env.${env}.vars]`;
  const start = toml.indexOf(`\n${section}\n`);
  if (start < 0) return undefined;
  const body = toml.slice(start + section.length + 2).split(/\n\[/)[0]!;
  return body.match(/^TURNSTILE_SITE_KEY\s*=\s*"([^"]*)"/m)?.[1] || undefined;
}
const rows = <T>(name: string): T[] => JSON.parse(readFileSync(join(queryDir, `${name}.json`), "utf8"))[0].results as T[];

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
type Day = { date: string; condor: string; raw: number; status: "reconstructed" | "published" };
const days = [...rows<Day>("jan1"), ...rows<Day>("recent")];
const launch = rows<{ value: string }>("launch")[0]?.value ?? null;

const input = buildSiteInput({
  today,
  generatedAt: new Date().toISOString(),
  environment,
  launchDate: launch,
  repoUrl: "https://github.com/cornishe/uscondor",
  turnstileSiteKey: turnstileSiteKey(environment),
  daily: days,
  periods: rows<{ month: string; cpi_ref_month: string; cpi_value: number; target: number }>("periods").map((p) => ({
    month: p.month,
    cpiRefMonth: p.cpi_ref_month,
    cpiValue: p.cpi_value,
    target: p.target,
  })),
  revisions: rows<{ ref_month: string; old_value: number; new_value: number; detected_at: string }>("revisions").map(
    (r) => ({ refMonth: r.ref_month, oldValue: r.old_value, newValue: r.new_value, detectedAt: r.detected_at }),
  ),
});

mkdirSync(join(outDir, "data"), { recursive: true });
const manifest = [];
for (const f of await siteFiles(input, null)) {
  writeFileSync(join(outDir, f.key), f.body);
  manifest.push({ key: f.key, contentType: f.contentType, cacheControl: f.cacheControl });
}
writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest));
console.log(`Built ${manifest.map((m) => m.key).join(", ")} for ${today} (${environment})`);
