import { describe, expect, it } from "vitest";
import { Series, addMonths, compareMonths, dailyValues } from "../src/engine/index.js";
import { cpiCsv, dailyCsv, monthlyCsv, statusFor, yearlyCsv } from "../src/output/csv.js";
import { parseBlsResponse, yearChunks } from "../src/sources/bls.js";
import { crossCheck, fredUrl, parseFredResponse } from "../src/sources/fred.js";

// Responses shaped like the real APIs; values are made up.
const blsBody = JSON.stringify({
  status: "REQUEST_SUCCEEDED",
  responseTime: 120,
  message: ["No Data Available for Series CUUR0000SA0 Year: 2027"],
  Results: {
    series: [
      {
        seriesID: "CUUR0000SA0",
        data: [
          { year: "2025", period: "M13", periodName: "Annual", value: "320.0", footnotes: [{}] },
          { year: "2025", period: "M11", periodName: "November", value: "324.122", footnotes: [{}] },
          {
            year: "2025",
            period: "M10",
            periodName: "October",
            value: "-",
            footnotes: [{ code: "X", text: "Data unavailable due to the 2025 lapse in appropriations." }],
          },
          { year: "2025", period: "M09", periodName: "September", value: "324.8", footnotes: [{}] },
          { year: "2025", period: "S02", periodName: "2nd Half", value: "322.0", footnotes: [{}] },
        ],
      },
    ],
  },
});

describe("BLS parsing", () => {
  it("keeps monthly values, skips annual and semiannual rows, and lists unavailable months", () => {
    const r = parseBlsResponse(blsBody);
    expect(r.values).toEqual([
      { refMonth: "2025-11", value: 324.122, footnotes: [] },
      { refMonth: "2025-09", value: 324.8, footnotes: [] },
    ]);
    expect(r.unavailable).toEqual([
      { refMonth: "2025-10", rawValue: "-", footnotes: ["Data unavailable due to the 2025 lapse in appropriations."] },
    ]);
    expect(r.messages).toHaveLength(1);
  });

  it("throws when the request did not succeed", () => {
    const body = JSON.stringify({ status: "REQUEST_NOT_PROCESSED", message: ["daily threshold reached"] });
    expect(() => parseBlsResponse(body)).toThrow(/daily threshold/);
  });

  it("splits 1913–2026 into requests of at most 20 years", () => {
    const chunks = yearChunks(1913, 2026);
    expect(chunks[0]).toEqual([1913, 1932]);
    expect(chunks[chunks.length - 1]).toEqual([2013, 2026]);
    expect(chunks).toHaveLength(6);
    for (const [a, b] of chunks) expect(b - a).toBeLessThan(20);
  });
});

describe("FRED parsing and cross-check", () => {
  const fredBody = JSON.stringify({
    observations: [
      { date: "2025-09-01", value: "324.800" },
      { date: "2025-10-01", value: "." },
      { date: "2025-11-01", value: "324.100" },
      { date: "2025-12-01", value: "325.0" },
    ],
  });

  it("parses values and skips FRED's '.' placeholders", () => {
    expect(parseFredResponse(fredBody)).toEqual([
      { refMonth: "2025-09", value: 324.8 },
      { refMonth: "2025-11", value: 324.1 },
      { refMonth: "2025-12", value: 325 },
    ]);
  });

  it("throws on a FRED error", () => {
    expect(() => parseFredResponse(JSON.stringify({ error_message: "Bad API key" }))).toThrow(/Bad API key/);
  });

  it("reports matches, mismatches, and months only one side has", () => {
    const bls = parseBlsResponse(blsBody).values;
    const c = crossCheck(bls, parseFredResponse(fredBody));
    expect(c.matched).toBe(1);
    expect(c.mismatches).toEqual([{ refMonth: "2025-11", bls: 324.122, fred: 324.1 }]);
    expect(c.onlyInBls).toEqual([]);
    expect(c.onlyInFred).toEqual(["2025-12"]);
  });

  it("builds the request URL with the key as a query parameter", () => {
    const u = new URL(fredUrl("abc"));
    expect(u.searchParams.get("series_id")).toBe("CPIAUCNS");
    expect(u.searchParams.get("api_key")).toBe("abc");
  });
});

describe("CSV output (SPEC §11)", () => {
  const obs = [];
  for (let m = "1913-01", i = 0; compareMonths(m, "1914-12") <= 0; m = addMonths(m, 1), i++) {
    obs.push({ refMonth: m, value: 10 + i * 0.1 });
  }
  const values = dailyValues(new Series(obs), "1913-01", "1915-01");

  it("labels values before the launch date as reconstructed", () => {
    expect(statusFor("2026-12-31", undefined)).toBe("reconstructed");
    expect(statusFor("2026-12-31", "2027-01-01")).toBe("reconstructed");
    expect(statusFor("2027-01-01", "2027-01-01")).toBe("published");
  });

  it("writes one daily row per date with the spec's columns", () => {
    const lines = dailyCsv(values).trimEnd().split("\n");
    expect(lines[0]).toBe("date,condor,status,cpi_ref_month,cpi_value,formula_version");
    expect(lines[1]).toBe("1913-01-01,1.0000,reconstructed,1913-01,10,1");
    expect(lines).toHaveLength(values.length + 1);
  });

  it("writes monthly first/last-day rows and yearly January 1 rows", () => {
    const monthly = monthlyCsv(values).trimEnd().split("\n");
    expect(monthly).toHaveLength(1 + 25);
    expect(monthly[1]).toMatch(/^1913-01,1\.0000,1\.0000,reconstructed,1913-01,10,1$/);
    const yearly = yearlyCsv(values).trimEnd().split("\n");
    expect(yearly).toEqual(["year,condor_jan_1,usd_in_1913_dollars,status", "1913,1.0000,1.0000,reconstructed", expect.stringMatching(/^1914,/), expect.stringMatching(/^1915,/)]);
  });

  it("quotes CPI footnotes", () => {
    expect(cpiCsv([{ refMonth: "2025-09", value: 324.8, footnotes: ['say "hi"', "b"] }])).toBe(
      'ref_month,value,footnotes\n2025-09,324.8,"say ""hi"" | b"\n',
    );
  });
});
