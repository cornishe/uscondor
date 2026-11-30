import { describe, expect, it } from "vitest";
import {
  type Observation,
  Series,
  addMonths,
  applicableIndices,
  compareMonths,
  cutoffDate,
  dailyValues,
  daysInMonth,
  isLeapYear,
  roundPublished,
  valueOn,
} from "../src/engine/index.js";

/**
 * Synthetic series: every month from 1913-01 through `through`, with
 * value = f(monthsSinceBase). All numbers here are made up for testing;
 * real BLS data is exercised by the backfill, not by these unit tests.
 */
function synthetic(
  through: string,
  f: (i: number) => number = (i) => 10 * Math.pow(1.003, i),
  opts: { skip?: string[]; release?: Record<string, string> } = {},
): Observation[] {
  const obs: Observation[] = [];
  for (let m = "1913-01", i = 0; compareMonths(m, through) <= 0; m = addMonths(m, 1), i++) {
    if (opts.skip?.includes(m)) continue;
    const o: Observation = { refMonth: m, value: f(i) };
    const r = opts.release?.[m];
    if (r) o.releaseDate = r;
    obs.push(o);
  }
  return obs;
}

/** Spec §5, written out independently of the engine. */
function expectedDay(v0: number, t: number, d: number, days: number): number {
  return v0 * Math.pow(t / v0, d / days);
}

const last = <T>(xs: T[]): T => xs[xs.length - 1]!;

describe("month helpers", () => {
  it("knows month lengths and leap years", () => {
    expect(daysInMonth("2024-02")).toBe(29);
    expect(daysInMonth("2025-02")).toBe(28);
    expect(daysInMonth("2026-04")).toBe(30);
    expect(daysInMonth("2026-12")).toBe(31);
    expect(isLeapYear(1900)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
  });

  it("puts Cutoff(M) on the 25th of M−1, across year boundaries", () => {
    expect(cutoffDate("2026-01")).toBe("2025-12-25");
    expect(cutoffDate("2025-12")).toBe("2025-11-25");
  });
});

describe("rounding (SPEC §5.1)", () => {
  it("rounds to 4 decimals and always prints 4 decimals", () => {
    expect(roundPublished(1)).toBe("1.0000");
    expect(roundPublished(33.32)).toBe("33.3200");
    expect(roundPublished(1.00004)).toBe("1.0000");
    expect(roundPublished(1.00006)).toBe("1.0001");
    expect(roundPublished(-1.00006)).toBe("-1.0001");
  });
  it("rejects non-finite values", () => {
    expect(() => roundPublished(NaN)).toThrow();
    expect(() => roundPublished(Infinity)).toThrow();
  });
});

describe("input validation", () => {
  it("rejects duplicates, missing base, bad values, and pre-1913 months", () => {
    const obs = synthetic("1913-06");
    expect(() => new Series([...obs, { refMonth: "1913-03", value: 10 }])).toThrow(/Duplicate/);
    expect(() => new Series(obs.slice(1))).toThrow(/base/);
    expect(() => new Series([...obs, { refMonth: "1913-07", value: 0 }])).toThrow(/Invalid CPI/);
    expect(() => new Series([...obs, { refMonth: "1912-12", value: 9 }])).toThrow(/before the base/);
    expect(() => new Series([...obs, { refMonth: "1913-07", value: 10, releaseDate: "1913-02-30" }])).toThrow(
      /release date/,
    );
  });
});

describe("the first months (SPEC §3, §4)", () => {
  const series = new Series(synthetic("1914-12"));
  const values = dailyValues(series, "1913-01", "1913-04");

  it("is exactly 1.0000 through March 1913, because M−2 is before the base", () => {
    for (const v of values.filter((v) => v.month <= "1913-03")) {
      expect(v.condor).toBe("1.0000");
      expect(v.raw).toBe(1);
    }
  });

  it("starts moving in April 1913, reaching I(1913-02)/I_base on April 30", () => {
    const apr30 = last(values);
    expect(apr30.date).toBe("1913-04-30");
    expect(apr30.cpiRefMonth).toBe("1913-02");
    expect(apr30.raw).toBe(series.get("1913-02")!.value / series.base.value);
  });
});

describe("normal months (SPEC §5)", () => {
  const series = new Series(synthetic("2026-10"));
  const values = dailyValues(series, "2026-11", "2026-12");
  const nov = values.filter((v) => v.month === "2026-11");
  const dec = values.filter((v) => v.month === "2026-12");

  it("uses CPI for M−2", () => {
    expect(nov[0]!.cpiRefMonth).toBe("2026-09");
    expect(dec[0]!.cpiRefMonth).toBe("2026-10");
  });

  it("ends each month exactly on the target A(M)/I_base", () => {
    expect(last(dec).raw).toBe(series.get("2026-10")!.value / series.base.value);
  });

  it("matches the formula for every day", () => {
    const v0 = last(nov).raw;
    const t = last(dec).raw;
    dec.forEach((v, i) => expect(v.raw).toBeCloseTo(expectedDay(v0, t, i + 1, 31), 12));
  });

  it("rises every day under steady inflation, with no jump between months", () => {
    for (let i = 1; i < values.length; i++) expect(values[i]!.raw).toBeGreaterThan(values[i - 1]!.raw);
    expect(nov).toHaveLength(30);
    expect(dec).toHaveLength(31);
  });

  it("gives the same answer from valueOn and dailyValues", () => {
    expect(valueOn(series, "2026-12-15")).toEqual(dec[14]);
  });

  it("does not depend on where the caller starts", () => {
    const fromEarlier = dailyValues(series, "1990-01", "2026-12").filter((v) => v.month === "2026-12");
    expect(fromEarlier).toEqual(dec);
  });
});

describe("SPEC §8 worked example", () => {
  // I_base = 9.8; I(2026-09) = 323.4 so T(Nov) = 33; I(2026-10) = 326.536 so T(Dec) = 33.32.
  const obs = synthetic("2026-10", (i) => (i === 0 ? 9.8 : 100)).map((o) =>
    o.refMonth === "2026-09" ? { ...o, value: 323.4 } : o.refMonth === "2026-10" ? { ...o, value: 326.536 } : o,
  );
  const series = new Series(obs);
  const dec = dailyValues(series, "2026-12", "2026-12");

  it("matches the published example", () => {
    expect(last(dec).condor).toBe("33.3200");
    expect(dec[0]!.raw).toBeCloseTo(33 * Math.pow(33.32 / 33, 1 / 31), 12);
  });

  it("stays flat at 33.0000 if October CPI is missing", () => {
    const flat = dailyValues(new Series(obs.filter((o) => o.refMonth !== "2026-10")), "2026-12", "2026-12");
    for (const v of flat) expect(v.condor).toBe("33.0000");
  });
});

describe("the 2025 shutdown (SPEC §9)", () => {
  // October 2025 never published; September published late on 2025-10-24;
  // November published 2025-12-18.
  const release = {
    "2025-08": "2025-09-11",
    "2025-09": "2025-10-24",
    "2025-11": "2025-12-18",
    "2025-12": "2026-01-13",
  };
  const series = new Series(synthetic("2025-12", undefined, { skip: ["2025-10"], release }));
  const a = Object.fromEntries(applicableIndices(series, "2026-02").map((x) => [x.month, x.refMonth]));

  it("uses late-but-before-cutoff September CPI for November", () => {
    expect(a["2025-11"]).toBe("2025-09");
  });

  it("holds December flat, because October does not exist", () => {
    expect(a["2025-12"]).toBe("2025-09");
    const dec = dailyValues(series, "2025-12", "2025-12");
    const nov30 = valueOn(series, "2025-11-30");
    for (const v of dec) expect(v.raw).toBe(nov30.raw);
  });

  it("catches up fully in January using November CPI", () => {
    expect(a["2026-01"]).toBe("2025-11");
    expect(valueOn(series, "2026-01-31").raw).toBe(series.get("2025-11")!.value / series.base.value);
  });

  it("is unaffected if October 2025 is filled in later", () => {
    const filled = new Series([
      ...synthetic("2025-12", undefined, { skip: ["2025-10"], release }),
      { refMonth: "2025-10", value: 999, releaseDate: "2026-03-01" },
    ]);
    expect(dailyValues(filled, "2025-10", "2026-02")).toEqual(dailyValues(series, "2025-10", "2026-02"));
  });
});

describe("late BLS publication (SPEC §7.2)", () => {
  it("ignores a value published after Cutoff(M) for M, and uses it in M+1", () => {
    // September CPI published Oct 26, one day after November's cutoff.
    const series = new Series(synthetic("2025-10", undefined, { release: { "2025-09": "2025-10-26" } }));
    const a = Object.fromEntries(applicableIndices(series, "2025-12").map((x) => [x.month, x.refMonth]));
    expect(a["2025-11"]).toBe("2025-08");
    expect(a["2025-12"]).toBe("2025-10");
  });

  it("counts a value published on the cutoff date itself", () => {
    const series = new Series(synthetic("2025-10", undefined, { release: { "2025-09": "2025-10-25" } }));
    const a = Object.fromEntries(applicableIndices(series, "2025-11").map((x) => [x.month, x.refMonth]));
    expect(a["2025-11"]).toBe("2025-09");
  });
});

describe("deflation (SPEC §5)", () => {
  it("lets Condor fall, with no floor", () => {
    const series = new Series(synthetic("1932-12", (i) => 20 * Math.pow(0.99, i)));
    const values = dailyValues(series, "1932-01", "1932-12");
    for (let i = 1; i < values.length; i++) expect(values[i]!.raw).toBeLessThan(values[i - 1]!.raw);
  });
});

describe("leap years", () => {
  it("compounds over 29 days in February 2024", () => {
    const series = new Series(synthetic("2023-12"));
    const feb = dailyValues(series, "2024-02", "2024-02");
    expect(feb).toHaveLength(29);
    expect(last(feb).date).toBe("2024-02-29");
    const v0 = valueOn(series, "2024-01-31").raw;
    expect(feb[13]!.raw).toBeCloseTo(expectedDay(v0, last(feb).raw, 14, 29), 12);
  });
});
