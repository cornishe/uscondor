/**
 * POST /api/ingest/bls: a BLS reply fetched by the bls-relay GitHub workflow.
 *
 * BLS limits requests per second per address, and Cloudflare Workers share
 * outgoing addresses, so on busy days (CPI release mornings) BLS refuses the
 * Worker's own pull. GitHub's runners use other addresses. The workflow asks
 * here first whether a pull is still needed today; if so, it fetches from BLS
 * and posts the raw reply here, and the normal daily run checks, stores, logs
 * and publishes it exactly as if the Worker had fetched it.
 *
 * Authenticated with the INGEST_TOKEN secret (Authorization: Bearer ...).
 * An empty body only asks whether a pull is needed and changes nothing.
 */
import { type Env, lastBlsSuccessDate, runDaily } from "./job.js";
import { newYorkDate, tokenMatches } from "./rules.js";

export const INGEST_PATH = "/api/ingest/bls";
const MAX_BODY_BYTES = 1_000_000;

function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function handleIngest(request: Request, env: Env, now = new Date()): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  if (!env.INGEST_TOKEN) return json(503, { ok: false, error: "INGEST_TOKEN is not set on this Worker" });
  if (!(await tokenMatches(request.headers.get("Authorization"), env.INGEST_TOKEN))) {
    return json(401, { ok: false, error: "unauthorized" });
  }
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > MAX_BODY_BYTES) return json(413, { ok: false, error: "too large" });
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return json(413, { ok: false, error: "too large" });

  const today = newYorkDate(now);
  const needed = (await lastBlsSuccessDate(env.DB)) !== today;
  if (!body) return json(200, { ok: true, environment: env.ENVIRONMENT, today, needed });
  if (!needed) return json(200, { ok: true, environment: env.ENVIRONMENT, today, needed, action: "skipped" });

  const report = await runDaily(env, now, { blsRelay: body });
  const pulled = (await lastBlsSuccessDate(env.DB)) === today;
  return json(pulled ? 200 : 422, {
    ok: pulled,
    environment: env.ENVIRONMENT,
    today,
    action: "relayed",
    problems: report.problems,
    news: report.news,
  });
}
