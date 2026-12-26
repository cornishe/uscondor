import { describe, expect, it } from "vitest";
import { BASE_MONTH, Series, addMonths, applicableIndices, compareMonths, dailyValues, target } from "../src/engine/index.js";
import { buildSiteInput, siteFiles } from "../src/site/build.js";

// Synthetic series, 1913-01 through 2026-10, so values exist through 2026-12.
const obs = [];
for (let m = "1913-01", i = 0; compareMonths(m, "2026-10") <= 0; m = addMonths(m, 1), i++) obs.push({ refMonth: m, value: 10 * Math.pow(1.0025, i) });
const series = new Series(obs);
const values = dailyValues(series, BASE_MONTH, "2026-12").map((v) => ({ ...v, status: "reconstructed" as const }));
const periods = applicableIndices(series, "2026-12").map((a) => ({ month: a.month, cpiRefMonth: a.refMonth, cpiValue: a.value, target: target(a, series) }));
const args = { today: "2026-11-30", generatedAt: "2026-11-30T13:50:00Z", environment: "production", launchDate: null, repoUrl: "https://github.com/cornishe/uscondor", daily: values, periods, revisions: [] };

describe("site", () => {
  it("puts today's published value in the title, hero and latest.json", async () => {
    const files = await siteFiles(buildSiteInput(args), null);
    const html = files.find((f) => f.key === "index.html")!.body;
    const today = values.find((v) => v.date === "2026-11-30")!.condor;
    expect(html).toContain(`<title>Condor: 1 Condor = $${today} on November 30, 2026`);
    expect(html).toContain(`<span class="value">$${today}</span>`);
    const latest = JSON.parse(files.find((f) => f.key === "data/latest.json")!.body);
    expect(latest).toMatchObject({ date: "2026-11-30", condor: today, cpi_ref_month: "2026-09" });
    expect(latest.scheduled).toHaveLength(31);
    expect(latest.scheduled[30]).toEqual({ date: "2026-12-31", condor: values.at(-1)!.condor, status: "reconstructed" });
    expect(files.map((f) => f.key)).toEqual(["index.html", "data/latest.json"]);
  });

  it("has the Ways to use section, linked from the menu, with today's example amounts", async () => {
    const html = (await siteFiles(buildSiteInput(args), null))[0]!.body;
    expect(html).toContain('<a href="#uses">Ways to use</a>');
    expect(html).toContain('<section id="uses"');
    const rent = (60 * values.find((v) => v.date === "2026-11-30")!.raw).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    expect(html).toContain(`costs <strong>$${rent}</strong> today`);
  });

  it("has the Common questions section, linked from the menu", async () => {
    const html = (await siteFiles(buildSiteInput(args), null))[0]!.body;
    expect(html).toContain('<a href="#faq">Questions</a>');
    expect(html).toContain('<section id="faq"');
    expect(html).toContain("Is Condor a currency or a cryptocurrency?");
    expect(html).toContain("official CPI understated?");
  });

  it("writes CSVs and checksums only when asked", async () => {
    const files = await siteFiles(buildSiteInput(args), values);
    expect(files.map((f) => f.key)).toEqual(["index.html", "data/latest.json", "data/daily.csv", "data/monthly.csv", "data/yearly.csv", "data/checksums.txt"]);
    const sums = files.find((f) => f.key === "data/checksums.txt")!.body.trim().split("\n");
    expect(sums.map((l) => l.split("  ")[1])).toEqual(["daily.csv", "monthly.csv", "yearly.csv"]);
  });

  it("marks the staging site and keeps it out of search engines", async () => {
    const html = (await siteFiles(buildSiteInput({ ...args, environment: "staging" }), null))[0]!.body;
    expect(html).toContain('class="banner"');
    expect(html).toContain('name="robots" content="noindex"');
  });

  it("lists BLS revisions when there are any", async () => {
    const revisions = [{ refMonth: "2026-08", oldValue: 336.1, newValue: 336.2, detectedAt: "2026-11-12T13:45:00Z" }];
    const html = (await siteFiles(buildSiteInput({ ...args, revisions }), null))[0]!.body;
    expect(html).toContain("<th scope=\"row\">August 2026</th><td>336.1</td><td>336.2</td>");
  });

  it("refuses to build without a value for today", () => {

    return expect(siteFiles(buildSiteInput({ ...args, today: "2027-02-01" }), null)).rejects.toThrow(/No value/);
  });
});

describe("launch month published before the launch date was set (SPEC §7.3)", () => {
  // January 2027 was stored on 2026-12-26, before launch_date existed, so its
  // rows say "reconstructed" and are append-only. The launch date decides.
  const build = async (today: string, launchDate: string | null) => {
    const day = (date: string, condor: string) => ({ date, condor, raw: Number(condor), status: "reconstructed" as const });
    const site = buildSiteInput({
      today,
      generatedAt: `${today}T06:00:00Z`,
      environment: "production",
      launchDate,
      repoUrl: "https://example.org",
      daily: [day("1913-01-01", "1.0000"), day("2026-12-31", "34.4400"), day("2027-01-01", "34.4350"), day("2027-01-02", "34.4302")],
      periods: [
        { month: "1913-01", cpiRefMonth: "1913-01", cpiValue: 9.8, target: 1 },
        { month: "2026-12", cpiRefMonth: "2026-10", cpiValue: 337.511, target: 34.4399 },
        { month: "2027-01", cpiRefMonth: "2026-11", cpiValue: 336.04, target: 34.2898 },
      ],
      revisions: [],
    });
    const latest = (await siteFiles(site, null)).find((f) => f.key === "data/latest.json")!;
    return { site, status: JSON.parse(latest.body).status as string };
  };
  it("latest.json says published from the launch date on, whatever the stored row says", async () => {
    expect((await build("2027-01-01", "2027-01-01")).status).toBe("published");
    expect((await build("2027-01-02", "2027-01-01")).status).toBe("published");
  });
  it("lists January 1 once when both queries return it", async () => {
    const twice = { ...args, daily: [...values.filter((v) => v.date.endsWith("-01-01")), ...values.filter((v) => v.date >= "2025-12-10")], today: "2026-01-10" };
    const { years, days } = buildSiteInput(twice);
    expect(new Set(years.map((y) => y.year)).size).toBe(years.length);
    expect(new Set(days.map((d) => d.date)).size).toBe(days.length);
  });
  it("labels every value in yearly.csv and latest.json's scheduled list (SPEC §7.3, §11)", async () => {
    const { yearlyCsv } = await import("../src/output/csv.js");
    const day = (date: string) => ({ ...values[0]!, date, month: date.slice(0, 7) });
    expect(yearlyCsv([day("2026-01-01"), day("2027-01-01")], "2027-01-01").trim().split("\n").map((l) => l.split(",").at(-1))).toEqual([
      "status",
      "reconstructed",
      "published",
    ]);
    const { latestJson } = await import("../src/site/render.js");
    expect(latestJson((await build("2026-12-31", "2027-01-01")).site).scheduled.map((s) => s.status)).toEqual(["published", "published"]);
  });
  it("stays reconstructed before the launch date, or with none set", async () => {
    expect((await build("2026-12-31", "2027-01-01")).status).toBe("reconstructed");
    expect((await build("2027-01-01", null)).status).toBe("reconstructed");
  });
});
