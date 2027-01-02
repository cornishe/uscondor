/**
 * The daily job (Phase 5). Runs on the Worker's cron.
 *
 * 1. Fetch recent CPI from BLS; store the raw response in R2 and log the pull.
 * 2. Record new values (or send them to the review queue); log revisions.
 * 3. Publish every month whose cutoff has passed, unless something blocks it.
 * 4. Email a summary when anything happened that a person should know about.
 */
import {
  type DailyValue,
  type DateStr,
  type Month,
  type Observation,
  Series,
  addMonths,
  applicableIndices,
  cutoffDate,
  dailyValues,
  target,
} from "../engine/index.js";
import { BLS_API_URL, BLS_SERIES_ID, parseBlsResponse } from "../sources/bls.js";
import { FRED_API_URL, FRED_SERIES_ID, parseFredResponse } from "../sources/fred.js";
import { sendAlert } from "./email.js";
import {
  afterOutage,
  blsFailureSeverity,
  missedPullDay,
  monthsDue,
  newYorkDate,
  nextPullText,
  overdueRefMonth,
  retryDelay,
  reviewReasons,
} from "./rules.js";
import { publishSite } from "./site.js";

export interface Env {
  DB: D1Database;
  RAW: R2Bucket;
  SITE: R2Bucket;
  ALERT_EMAIL?: SendEmail;
  ENVIRONMENT: string;
  BLS_API_KEY?: string;
  FRED_API_KEY?: string;
  ALERT_EMAIL_TO?: string;
  /** Contact form: Turnstile keys (the site key is public) and the per-IP rate limit. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  CONTACT_LIMIT?: RateLimit;
  /** Shared with the bls-relay GitHub workflow, which posts BLS replies to /api/ingest/bls. */
  INGEST_TOKEN?: string;
  /** GitHub fine-grained token (Actions: write on this repo only) to start bls-relay when BLS refuses us. */
  RELAY_DISPATCH_TOKEN?: string;
  /** Override for local testing only, like BLS_API_URL. */
  RELAY_DISPATCH_URL?: string;
  /** Overrides for local testing only. */
  BLS_API_URL?: string;
  FRED_API_URL?: string;
}

const USER_AGENT = "uscondor (+https://uscondor.org)";

interface Pull {
  id: number;
  ok: boolean;
  body?: string;
  error?: string;
}

interface Report {
  /** Something a person must act on. */
  problems: string[];
  /** Good news worth an email (a new month published, a new CPI value). */
  news: string[];
  /** Everything else, for the log. */
  notes: string[];
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Fetch with retries (see retryDelay); store the raw body in R2 and log the pull
 * either way. With `relayed`, the body was fetched from BLS by the bls-relay
 * GitHub workflow (BLS refuses Cloudflare's shared addresses at busy times) and
 * is checked, stored and logged exactly like one fetched here.
 */
async function pull(
  env: Env,
  source: "BLS" | "FRED",
  url: string,
  init: RequestInit,
  description: string,
  now: Date,
  relayed?: string,
): Promise<Pull> {
  let status: number | null = null;
  let body: string | undefined;
  let error: string | null = null;
  let tries = 0;
  if (relayed !== undefined) {
    status = 200;
    body = relayed;
    description = `${description} (relayed by GitHub Actions)`;
  }
  while (relayed === undefined) {
    tries++;
    let retryAfter: string | null = null;
    try {
      const res = await fetch(url, { ...init, headers: { ...init.headers, "User-Agent": USER_AGENT } });
      status = res.status;
      retryAfter = res.headers.get("Retry-After");
      body = await res.text();
      if (res.ok) {
        error = null;
        break;
      }
      error = `HTTP ${res.status}`;
    } catch (e) {
      status = null;
      error = String(e);
    }
    const delay = retryDelay(tries, status, retryAfter, source === "BLS");
    if (delay === null) break;
    console.log(`${source} try ${tries} failed (${error}); waiting ${delay / 1000}s`);
    await new Promise((r) => setTimeout(r, delay));
  }
  if (error !== null && tries > 1) error = `${error} after ${tries} tries`;

  let ok = error === null && body !== undefined;
  if (ok && source === "BLS") {
    try {
      parseBlsResponse(body!);
    } catch (e) {
      ok = false;
      error = String(e);
    }
  }

  // The relay does not pass on BLS's status code, so claim none for a failed relay.
  if (relayed !== undefined && !ok) status = null;

  let hash: string | null = null;
  let key: string | null = null;
  if (body !== undefined) {
    hash = await sha256(body);
    key = `pulls/${source.toLowerCase()}/${now.toISOString()}.json`;
    await env.RAW.put(key, body, { customMetadata: { sha256: hash, request: description } });
  }
  const row = await env.DB.prepare(
    "INSERT INTO source_pulls (source, request, fetched_at, http_status, sha256, r2_key, ok, error) " +
      "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) RETURNING id",
  )
    .bind(source, description, now.toISOString(), status, hash, key, ok ? 1 : 0, error)
    .first<{ id: number }>();
  return { id: row!.id, ok, ...(ok ? { body: body! } : { error: error ?? "unknown error" }) };
}

async function loadObservations(db: D1Database): Promise<Observation[]> {
  const { results } = await db
    .prepare("SELECT ref_month, value, release_date FROM cpi_observations ORDER BY ref_month")
    .all<{ ref_month: string; value: number; release_date: string | null }>();
  return results.map((r) => ({
    refMonth: r.ref_month,
    value: r.value,
    ...(r.release_date ? { releaseDate: r.release_date } : {}),
  }));
}

async function getState(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM state WHERE key = ?1").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

function setState(db: D1Database, key: string, value: string, now: Date): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO state (key, value, updated_at) VALUES (?1, ?2, ?3) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(key, value, now.toISOString());
}

/** Step 2: record new CPI values, queue doubtful ones, log revisions. */
async function recordNewValues(env: Env, blsPull: Pull, today: DateStr, lastOkDate: DateStr | null, now: Date, report: Report) {
  const parsed = parseBlsResponse(blsPull.body!);
  const recorded = new Map((await loadObservations(env.DB)).map((o) => [o.refMonth, o]));
  let latest = [...recorded.values()].at(-1)!;
  const outage = afterOutage(lastOkDate, today);
  let fred: Map<Month, number> | null | undefined;

  const getFred = async (): Promise<Map<Month, number> | null> => {
    if (fred !== undefined) return fred;
    if (!env.FRED_API_KEY) return (fred = null);
    const u = new URL(env.FRED_API_URL ?? FRED_API_URL);
    u.searchParams.set("series_id", FRED_SERIES_ID);
    u.searchParams.set("file_type", "json");
    u.searchParams.set("observation_start", `${Number(today.slice(0, 4)) - 1}-01-01`);
    const description = `GET ${FRED_API_URL}?series_id=${FRED_SERIES_ID}&observation_start=${u.searchParams.get("observation_start")}`;
    u.searchParams.set("api_key", env.FRED_API_KEY);
    const p = await pull(env, "FRED", u.toString(), {}, description, now);
    if (!p.ok) {
      report.notes.push("FRED cross-check unavailable today (request failed).");
      return (fred = null);
    }
    try {
      return (fred = new Map(parseFredResponse(p.body!).map((x) => [x.refMonth, x.value])));
    } catch (e) {
      report.notes.push(`FRED cross-check unavailable: ${String(e)}`);
      return (fred = null);
    }
  };

  for (const v of [...parsed.values].sort((a, b) => (a.refMonth < b.refMonth ? -1 : 1))) {
    const existing = recorded.get(v.refMonth);
    if (existing) {
      if (existing.value !== v.value) {
        const seen = await env.DB.prepare(
          "SELECT 1 FROM cpi_revisions WHERE ref_month = ?1 AND new_value = ?2",
        )
          .bind(v.refMonth, v.value)
          .first();
        if (!seen) {
          await env.DB.prepare(
            "INSERT INTO cpi_revisions (ref_month, old_value, new_value, pull_id, detected_at) VALUES (?1, ?2, ?3, ?4, ?5)",
          )
            .bind(v.refMonth, existing.value, v.value, blsPull.id, now.toISOString())
            .run();
          report.problems.push(
            `BLS now shows ${v.refMonth} = ${v.value}, but Condor recorded ${existing.value}. ` +
              "Logged as a revision; Condor values are not changed (SPEC §6). Consider disclosing it on the site.",
          );
        }
      }
      continue;
    }
    if (v.refMonth <= latest.refMonth) continue; // A late fill-in of a skipped month: never used (SPEC §6).

    const pending = await env.DB.prepare(
      "SELECT 1 FROM review_queue WHERE ref_month = ?1 AND resolved_at IS NULL",
    )
      .bind(v.refMonth)
      .first();
    if (pending) {
      report.problems.push(`CPI ${v.refMonth} = ${v.value} is still waiting in the review queue.`);
      break;
    }

    const reasons = reviewReasons(latest, v);
    if (outage) reasons.push(`first seen on ${today} after Condor missed pulls since ${lastOkDate}; confirm the BLS release date`);
    const f = await getFred();
    if (f) {
      const fv = f.get(v.refMonth);
      if (fv === undefined) report.notes.push(`FRED does not have ${v.refMonth} yet; cross-check skipped.`);
      else if (fv !== v.value) reasons.push(`FRED shows ${fv}, BLS shows ${v.value}`);
    }

    if (reasons.length) {
      await env.DB.prepare(
        "INSERT INTO review_queue (ref_month, value, release_date, pull_id, reason, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
      )
        .bind(v.refMonth, v.value, today, blsPull.id, reasons.join("; "), now.toISOString())
        .run();
      report.problems.push(
        `CPI ${v.refMonth} = ${v.value} needs review: ${reasons.join("; ")}. ` +
          "Resolve it with the `review` workflow in GitHub Actions.",
      );
      break; // Later months wait until this one is settled.
    }

    await env.DB.prepare(
      "INSERT INTO cpi_observations (ref_month, value, release_date, pull_id, recorded_at) VALUES (?1, ?2, ?3, ?4, ?5)",
    )
      .bind(v.refMonth, v.value, today, blsPull.id, now.toISOString())
      .run();
    report.news.push(`Recorded CPI-U for ${v.refMonth}: ${v.value} (first seen ${today}).`);
    latest = { refMonth: v.refMonth, value: v.value, releaseDate: today };
    recorded.set(v.refMonth, latest);
  }

  if (parsed.unavailable.length) {
    for (const u of parsed.unavailable) {
      if (u.refMonth > latest.refMonth) report.notes.push(`BLS lists ${u.refMonth} without a value: ${u.footnotes.join("; ")}`);
    }
  }
}

/** Step 3: publish every month whose cutoff has passed (SPEC §7). */
async function publishDue(env: Env, today: DateStr, now: Date, report: Report) {
  const last = await env.DB.prepare("SELECT month, target FROM periods ORDER BY month DESC LIMIT 1").first<{
    month: string;
    target: number;
  }>();
  if (!last) throw new Error("No periods in the database; seed it first");
  const due = monthsDue(last.month, today);
  if (!due.length) return;

  const series = new Series(await loadObservations(env.DB));
  const launch = await getState(env.DB, "launch_date");
  const through = due.at(-1)!;
  const applicable = new Map(applicableIndices(series, through).map((a) => [a.month, a]));

  // Guard: the engine must reproduce what is already stored for the last month.
  const lastA = applicable.get(last.month)!;
  if (Math.abs(target(lastA, series) - last.target) > 1e-12) {
    report.problems.push(
      `Engine disagrees with stored target for ${last.month} (${target(lastA, series)} vs ${last.target}). Publishing stopped.`,
    );
    return;
  }

  for (const month of due) {
    const blocking = await env.DB.prepare(
      "SELECT ref_month FROM review_queue WHERE resolved_at IS NULL AND ref_month <= ?1 ORDER BY ref_month LIMIT 1",
    )
      .bind(addMonths(month, -2))
      .first<{ ref_month: string }>();
    if (blocking) {
      report.problems.push(
        `Publishing ${month} is on hold until CPI ${blocking.ref_month} is reviewed. ` +
          "Values will be published as soon as it is resolved (SPEC §7.1).",
      );
      return;
    }

    const a = applicable.get(month)!;
    const prev = applicable.get(addMonths(month, -1))!;
    const values: DailyValue[] = dailyValues(series, month, month);
    const status = (d: string) => (launch !== null && d >= launch ? "published" : "reconstructed");
    const stmts: D1PreparedStatement[] = [
      env.DB.prepare(
        "INSERT INTO periods (month, cpi_ref_month, cpi_value, target, start_value, formula_version, status, computed_at) " +
          "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
      ).bind(month, a.refMonth, a.value, target(a, series), target(prev, series), values[0]!.formulaVersion, status(`${month}-01`), now.toISOString()),
      ...values.map((v) =>
        env.DB.prepare(
          "INSERT INTO daily_values (date, month, condor, raw, status, formula_version) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        ).bind(v.date, v.month, v.condor, v.raw, status(v.date), v.formulaVersion),
      ),
    ];
    await env.DB.batch(stmts); // One transaction: the whole month or nothing.

    const first = values[0]!;
    const lastDay = values.at(-1)!;
    const flat = a.refMonth === prev.refMonth;
    report.news.push(
      `Published ${month}: ${first.condor} on ${first.date} to ${lastDay.condor} on ${lastDay.date}, ` +
        `using CPI ${a.refMonth} = ${a.value}` +
        (flat ? `. No new CPI was published by ${cutoffDate(month)}, so ${month} is flat (SPEC §3).` : "."),
    );
  }
}

const RELAY_WORKFLOW_URL = "https://api.github.com/repos/cornishe/uscondor/actions/workflows/bls-relay.yml/dispatches";

/**
 * Ask GitHub to start the bls-relay workflow for this environment now, instead
 * of waiting for its timer (GitHub ran the timed runs hours late in December
 * 2026). Returns null when started, or why it could not be.
 */
async function startBackupPull(env: Env): Promise<string | null> {
  try {
    const res = await fetch(env.RELAY_DISPATCH_URL ?? RELAY_WORKFLOW_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RELAY_DISPATCH_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
      },
      body: JSON.stringify({ ref: "main", inputs: { environment: env.ENVIRONMENT } }),
    });
    if (res.status === 204) return null;
    return `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`;
  } catch (e) {
    return String(e);
  }
}

/** The last day (New York) with a successful BLS pull, or null if none. */
export async function lastBlsSuccessDate(db: D1Database): Promise<DateStr | null> {
  const row = await db
    .prepare("SELECT max(fetched_at) AS at FROM source_pulls WHERE source = 'BLS' AND ok = 1")
    .first<{ at: string | null }>();
  return row?.at ? newYorkDate(new Date(row.at)) : null;
}

/**
 * The full daily run, or with `pullData: false` only a site rebuild (the
 * just-after-midnight run that rolls "today" over on the page). With
 * `blsRelay`, the BLS reply comes from the bls-relay workflow instead of a fetch.
 */
export async function runDaily(
  env: Env,
  now = new Date(),
  { pullData = true, blsRelay }: { pullData?: boolean; blsRelay?: string } = {},
): Promise<Report> {
  const report: Report = { problems: [], news: [], notes: [] };
  const today = newYorkDate(now);

  if (pullData) try {
    if (!env.BLS_API_KEY) throw new Error("BLS_API_KEY secret is not set");
    const lastOkDate = await lastBlsSuccessDate(env.DB);

    const year = Number(today.slice(0, 4));
    const body = JSON.stringify({
      seriesid: [BLS_SERIES_ID],
      startyear: String(year - 1),
      endyear: String(year),
      registrationkey: env.BLS_API_KEY,
    });
    const blsPull = await pull(
      env,
      "BLS",
      env.BLS_API_URL ?? BLS_API_URL,
      { method: "POST", headers: { "Content-Type": "application/json" }, body },
      `POST ${BLS_API_URL} seriesid=${BLS_SERIES_ID} startyear=${year - 1} endyear=${year}`,
      now,
      blsRelay,
    );

    if (!blsPull.ok) {
      // BLS refuses Cloudflare's shared addresses at busy times, so unless today
      // is already covered, start the backup pull from GitHub right away. Never
      // from a relayed run: that would loop.
      let backupStarted = false;
      if (blsRelay === undefined && lastOkDate !== today && env.RELAY_DISPATCH_TOKEN) {
        const failure = await startBackupPull(env);
        backupStarted = failure === null;
        if (failure !== null) {
          report.problems.push(
            `Could not start the backup BLS pull on GitHub (${failure}). ` +
              "If this says 401, the RELAY_DISPATCH_TOKEN has expired or was revoked: make a new one (docs/OPERATIONS.md).",
          );
        }
      }
      // The production job runs again at 18:45 UTC; after that run there is no retry today.
      const retryLater = env.ENVIRONMENT === "production" && now.getUTCHours() < 18;
      const severity = blsFailureSeverity(lastOkDate, today, retryLater);
      const detail = `BLS request failed (${blsPull.error}).`;
      if (blsRelay !== undefined) {
        report.problems.push(
          `BLS refused the Worker, and the backup pull from GitHub failed too (${blsPull.error}). ` +
            `Last successful pull: ${lastOkDate ?? "never"}. Nothing new is recorded or published until a pull succeeds; ` +
            `${nextPullText(env.ENVIRONMENT, now)}.`,
        );
      } else if (backupStarted) {
        // Not an alert: the backup reports its own success or failure, and the
        // just-after-midnight run reports a day that ended with no pull at all.
        report.notes.push(`${detail} The backup pull from GitHub has been started.`);
      } else if (severity === "note") {
        report.notes.push(
          lastOkDate === today
            ? `${detail} An earlier pull today succeeded, so nothing is affected.`
            : `${detail} The job retries later today.`,
        );
      } else {
        report.problems.push(
          `${detail} No successful pull today (last success: ${lastOkDate ?? "never"}). ` +
            `Nothing new is recorded or published until a pull succeeds; ${nextPullText(env.ENVIRONMENT, now)}.`,
        );
      }
    } else {
      await recordNewValues(env, blsPull, today, lastOkDate, now, report);
      // Publish only after a successful pull made after the cutoff, so a value
      // BLS published in time is never missed because of our own outage (SPEC §7.1).
      await publishDue(env, today, now, report);
      // Last, so an email about new CPI or a published month is titled with that.
      if (blsRelay !== undefined) {
        report.news.push(
          "BLS pull OK through the GitHub backup: BLS had refused the Worker's own pull. Nothing to do.",
        );
      }
    }

    const latest = await env.DB.prepare("SELECT max(ref_month) AS m FROM cpi_observations").first<{ m: string }>();
    const overdue = latest?.m ? overdueRefMonth(latest.m, today) : null;
    if (overdue && blsPull.ok) {
      report.problems.push(
        `CPI for ${overdue} has not been recorded yet (today is ${today}; cutoff is the 25th). ` +
          "Check the BLS release schedule and whether a value is waiting in review.",
      );
    }
  } catch (e) {
    report.problems.push(`The daily job failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }

  if (!pullData) try {
    const lastOkDate = await lastBlsSuccessDate(env.DB);
    const missed = missedPullDay(lastOkDate, today);
    if (missed) {
      report.problems.push(
        `No BLS pull succeeded on ${missed}, neither the Worker's nor the GitHub backup (last success: ${lastOkDate}). ` +
          `Check the bls-relay runs in GitHub Actions; ${nextPullText(env.ENVIRONMENT, now)}.`,
      );
    }
  } catch (e) {
    report.problems.push(`Could not check for missed BLS pulls: ${String(e)}`);
  }

  try {
    report.notes.push(await publishSite(env, now));
  } catch (e) {
    report.problems.push(`The website was not updated: ${e instanceof Error ? e.message : String(e)}`);
  }

  await notify(env, report, today, now);
  return report;
}

/** Step 4: at most one email per distinct message per day. */
async function notify(env: Env, report: Report, today: DateStr, now: Date) {
  for (const n of report.notes) console.log(n);
  if (!report.problems.length && !report.news.length) {
    await setState(env.DB, "last_run", `${now.toISOString()} ok`, now).run();
    return;
  }
  const subject = report.problems.length
    ? `[Condor ${env.ENVIRONMENT}] Action needed: ${report.problems.length} issue(s)`
    : `[Condor ${env.ENVIRONMENT}] ${report.news[0]!.split(":")[0]}`;
  const body = [
    report.problems.length ? `Needs attention:\n${report.problems.map((p) => `- ${p}`).join("\n")}` : "",
    report.news.length ? `Updates:\n${report.news.map((p) => `- ${p}`).join("\n")}` : "",
    report.notes.length ? `Notes:\n${report.notes.map((p) => `- ${p}`).join("\n")}` : "",
    `Run at ${now.toISOString()} (${today} New York), environment ${env.ENVIRONMENT}.`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const digest = await sha256(report.problems.concat(report.news).join("\n"));
  const lastSent = await getState(env.DB, "last_alert");
  const stmts = [setState(env.DB, "last_run", `${now.toISOString()} ${report.problems.length ? "problems" : "ok"}`, now)];
  if (lastSent !== `${today} ${digest}`) {
    try {
      if (await sendAlert(env.ALERT_EMAIL, env.ALERT_EMAIL_TO, subject, body, now)) {
        stmts.push(setState(env.DB, "last_alert", `${today} ${digest}`, now));
      }
    } catch (e) {
      console.error(`Sending alert failed: ${String(e)}\n${subject}\n${body}`);
    }
  }
  await env.DB.batch(stmts);
}
