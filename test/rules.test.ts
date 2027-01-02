import { describe, expect, it } from "vitest";
import {
  afterOutage,
  blsFailureSeverity,
  missedPullDay,
  monthsDue,
  newYorkDate,
  nextPullText,
  overdueRefMonth,
  previousDate,
  retryDelay,
  reviewReasons,
  tokenMatches,
} from "../src/worker/rules.js";

describe("dates", () => {
  it("uses the New York calendar date", () => {
    expect(newYorkDate(new Date("2026-12-01T03:00:00Z"))).toBe("2026-11-30"); // 22:00 EST
    expect(newYorkDate(new Date("2026-07-01T05:00:00Z"))).toBe("2026-07-01"); // 01:00 EDT
  });
  it("steps back across month and year boundaries", () => {
    expect(previousDate("2027-01-01")).toBe("2026-12-31");
    expect(previousDate("2028-03-01")).toBe("2028-02-29");
  });
});

describe("review rules (SPEC §10)", () => {
  const latest = { refMonth: "2026-10", value: 337.511 };
  it("accepts a normal next month", () => {
    expect(reviewReasons(latest, { refMonth: "2026-11", value: 338.0 })).toEqual([]);
  });
  it("flags skipped months", () => {
    expect(reviewReasons(latest, { refMonth: "2026-12", value: 338.0 })[0]).toMatch(/skips 1 month/);
  });
  it("flags moves over 3% per month, either direction", () => {
    expect(reviewReasons(latest, { refMonth: "2026-11", value: 350 })[0]).toMatch(/3\.70%/);
    expect(reviewReasons(latest, { refMonth: "2026-11", value: 320 })[0]).toMatch(/-5\.19%/);
  });
  it("scales the limit by the number of months elapsed", () => {
    // 5% over two months is within 3% per month, but the gap itself is flagged.
    expect(reviewReasons(latest, { refMonth: "2026-12", value: 337.511 * 1.05 })).toHaveLength(1);
  });
  it("rejects a value that is not newer", () => {
    expect(() => reviewReasons(latest, { refMonth: "2026-10", value: 338 })).toThrow();
  });
});

describe("months due (SPEC §7)", () => {
  it("publishes a month only after the 25th of the previous month has ended", () => {
    expect(monthsDue("2026-12", "2026-12-25")).toEqual([]);
    expect(monthsDue("2026-12", "2026-12-26")).toEqual(["2027-01"]);
  });
  it("catches up several months after an outage", () => {
    expect(monthsDue("2026-12", "2027-02-26")).toEqual(["2027-01", "2027-02", "2027-03"]);
  });
  it("has nothing to do when already ahead", () => {
    expect(monthsDue("2027-01", "2026-12-28")).toEqual([]);
  });
});

describe("outage detection (SPEC §7.1)", () => {
  it("treats a gap of more than a day since the last good pull as an outage", () => {
    expect(afterOutage("2026-12-14", "2026-12-15")).toBe(false);
    expect(afterOutage("2026-12-15", "2026-12-15")).toBe(false);
    expect(afterOutage("2026-12-12", "2026-12-15")).toBe(true);
  });
  it("does not flag the very first live pull", () => {
    expect(afterOutage(null, "2026-12-15")).toBe(false);
  });
});

describe("overdue CPI alert", () => {
  it("waits until the 18th", () => {
    expect(overdueRefMonth("2026-10", "2026-12-17")).toBeNull();
    expect(overdueRefMonth("2026-10", "2026-12-18")).toBe("2026-11");
  });
  it("is quiet once the previous month is recorded", () => {
    expect(overdueRefMonth("2026-11", "2026-12-20")).toBeNull();
  });
});

describe("BLS failure alerts", () => {
  it("is only a note when an earlier pull today succeeded", () => {
    expect(blsFailureSeverity("2026-12-04", "2026-12-04", false)).toBe("note");
  });
  it("is only a note on the morning run when yesterday succeeded and a retry is coming", () => {
    expect(blsFailureSeverity("2026-12-03", "2026-12-04", true)).toBe("note");
  });
  it("needs a person when the last run of the day fails with no success today", () => {
    expect(blsFailureSeverity("2026-12-03", "2026-12-04", false)).toBe("problem");
  });
  it("needs a person after more than a day of failures, even with a retry coming", () => {
    expect(blsFailureSeverity("2026-12-02", "2026-12-04", true)).toBe("problem");
    expect(blsFailureSeverity(null, "2026-12-04", true)).toBe("problem");
  });
});

describe("retrying a failed request", () => {
  const waits = (status: number | null, patient = true) => {
    const out: number[] = [];
    for (let n = 1; ; n++) {
      const d = retryDelay(n, status, null, patient);
      if (d === null) return out;
      out.push(d);
    }
  };
  it("retries brief failures twice, quickly", () => {
    expect(waits(503)).toEqual([2_000, 8_000]);
    expect(waits(null)).toEqual([2_000, 8_000]);
  });
  it("waits about 7 minutes in all when BLS throttles us (429)", () => {
    const w = waits(429);
    expect(w).toHaveLength(4);
    expect(w.reduce((a, b) => a + b, 0)).toBe(420_000);
  });
  it("keeps the short waits for FRED, which is only a cross-check", () => {
    expect(waits(429, false)).toEqual([2_000, 8_000]);
  });
  it("honours Retry-After, but never past two minutes or below its own wait", () => {
    expect(retryDelay(1, 429, "90")).toBe(90_000);
    expect(retryDelay(1, 429, "3600")).toBe(120_000);
    expect(retryDelay(2, 429, "5")).toBe(45_000);
    expect(retryDelay(1, 429, "Thu, 10 Dec 2026 19:00:00 GMT")).toBe(15_000);
  });
  it("stays well inside the 15 minutes a cron run may take, even with Retry-After", () => {
    let total = 0;
    for (let n = 1; ; n++) {
      const d = retryDelay(n, 429, "3600");
      if (d === null) break;
      total += d;
    }
    expect(total).toBe(600_000); // 10 minutes, leaving 5 for the rest of the run
  });
});

describe("next pull, for the alert email", () => {
  const at = (env: string, t: string) => nextPullText(env, new Date(t));
  it("names the Worker's next run in Mountain time", () => {
    expect(at("production", "2026-12-10T13:45:00Z")).toBe("the next try is Thursday 11:45 AM Mountain");
    expect(at("production", "2026-12-10T18:45:00Z")).toBe("the next try is Friday 6:45 AM Mountain");
    expect(at("staging", "2026-12-10T13:50:00Z")).toBe("the next try is Friday 6:50 AM Mountain");
  });
  it("is right for relays that report late in the evening, and in summer", () => {
    expect(at("production", "2027-01-01T00:32:00Z")).toBe("the next try is Friday 6:45 AM Mountain");
    expect(at("staging", "2027-07-01T13:50:00Z")).toBe("the next try is Friday 7:50 AM Mountain");
  });
});

describe("a day that ended with no BLS pull", () => {
  it("is reported by the run just after midnight", () => {
    expect(missedPullDay("2027-01-01", "2027-01-03")).toBe("2027-01-02");
  });
  it("is not reported when yesterday had one", () => {
    expect(missedPullDay("2027-01-02", "2027-01-03")).toBeNull();
    expect(missedPullDay("2027-01-03", "2027-01-03")).toBeNull();
  });
});

describe("relay token (POST /api/ingest/bls)", () => {
  const secret = "s3cret-token-value";
  it("accepts the right bearer token", async () => {
    expect(await tokenMatches(`Bearer ${secret}`, secret)).toBe(true);
  });
  it("refuses a wrong, partial or missing token", async () => {
    expect(await tokenMatches("Bearer nope", secret)).toBe(false);
    expect(await tokenMatches(`Bearer ${secret.slice(0, -1)}`, secret)).toBe(false);
    expect(await tokenMatches(secret, secret)).toBe(false);
    expect(await tokenMatches(null, secret)).toBe(false);
  });
  it("refuses everything when the Worker has no token set", async () => {
    expect(await tokenMatches("Bearer ", undefined)).toBe(false);
    expect(await tokenMatches("Bearer ", "")).toBe(false);
  });
});
