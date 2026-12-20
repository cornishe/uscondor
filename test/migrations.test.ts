import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

function db() {
  const d = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) d.exec(readFileSync(`migrations/${f}`, "utf8"));
  return d;
}
const upsert = (d: DatabaseSync, key: string, value: string) =>
  d
    .prepare(
      "INSERT INTO state (key, value, updated_at) VALUES (?, ?, 'now') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(key, value);

describe("launch_date is permanent", () => {
  it("can be set once", () => {
    const d = db();
    d.prepare("INSERT INTO state (key, value, updated_at) VALUES ('launch_date', '2027-01-01', 'now')").run();
    expect(() => upsert(d, "launch_date", "2027-02-01")).toThrow(/permanent/);
    expect(() => d.exec("INSERT OR REPLACE INTO state VALUES ('launch_date', '2027-02-01', 'now')")).toThrow(/permanent/);
    expect(() => d.exec("UPDATE state SET value = '2027-02-01' WHERE key = 'launch_date'")).toThrow(/permanent/);
    expect(() => d.exec("DELETE FROM state WHERE key = 'launch_date'")).toThrow(/permanent/);
    expect(() => d.exec("DELETE FROM state")).toThrow(/permanent/);
    expect(d.prepare("SELECT value FROM state WHERE key = 'launch_date'").get()).toEqual({ value: "2027-01-01" });
  });

  it("leaves the other state keys writable", () => {
    const d = db();
    d.prepare("INSERT INTO state (key, value, updated_at) VALUES ('launch_date', '2027-01-01', 'now')").run();
    upsert(d, "last_run", "a");
    upsert(d, "last_run", "b");
    expect(d.prepare("SELECT value FROM state WHERE key = 'last_run'").get()).toEqual({ value: "b" });
  });
});
