/**
 * The contact form: POST /api/contact, the only request a visitor can send to
 * the Worker. Mail goes to ALERT_EMAIL_TO through the same Email Routing binding
 * as the alerts, with Reply-To set to the visitor so a reply reaches them.
 *
 * Layers against bots and spam, cheapest first:
 *  1. Only POST, only from our own pages (Origin), small bodies only.
 *  2. Honeypot field and a minimum fill time. Bots that trip these get a fake
 *     "sent" reply, so they learn nothing.
 *  3. Per-IP rate limit (Workers rate limiting binding).
 *  4. Cloudflare Turnstile, verified server-side, including hostname and action.
 * Nothing is stored: no D1 writes, so the daily write budget is untouched.
 */
import { EmailMessage } from "cloudflare:email";
import {
  MAX_BODY_BYTES,
  TURNSTILE_ACTION,
  allowedHosts,
  checkFields,
  contactBody,
  contactSubject,
  readFields,
} from "./contact-rules.js";
import { buildMime } from "./email.js";
import type { Env } from "./job.js";

export const CONTACT_PATH = "/api/contact";
export const CONTACT_FROM = { name: "Condor contact form", address: "contact@uscondor.org" };
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

interface SiteverifyResult {
  success: boolean;
  hostname?: string;
  action?: string;
  "error-codes"?: string[];
}

async function verifyTurnstile(secret: string, token: string, ip: string | null, hosts: string[]): Promise<boolean> {
  const body = new FormData();
  body.append("secret", secret);
  body.append("response", token);
  if (ip) body.append("remoteip", ip);
  body.append("idempotency_key", crypto.randomUUID());
  const res = await fetch(SITEVERIFY, { method: "POST", body });
  if (!res.ok) throw new Error(`Turnstile siteverify returned HTTP ${res.status}`);
  const r = (await res.json()) as SiteverifyResult;
  if (!r.success) console.log(`Turnstile rejected: ${(r["error-codes"] ?? []).join(", ")}`);
  return r.success && r.action === TURNSTILE_ACTION && r.hostname !== undefined && hosts.includes(r.hostname);
}

function json(status: number, body: object, origin?: string): Response {
  const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (origin) headers["Access-Control-Allow-Origin"] = origin;
  return new Response(JSON.stringify(body), { status, headers });
}

export async function handleContact(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });

  const hosts = allowedHosts(env.ENVIRONMENT);
  const origin = request.headers.get("Origin");
  if (!origin || !hosts.some((h) => origin === `https://${h}`)) return json(403, { ok: false, error: "Forbidden" });

  const length = Number(request.headers.get("Content-Length") ?? "0");
  if (length > MAX_BODY_BYTES) return json(413, { ok: false, error: "That message is too long." }, origin);

  if (!env.TURNSTILE_SECRET_KEY || !env.ALERT_EMAIL || !env.ALERT_EMAIL_TO) {
    console.error("Contact form is not configured (TURNSTILE_SECRET_KEY, ALERT_EMAIL or ALERT_EMAIL_TO missing)");
    return json(503, { ok: false, error: "The contact form is not available right now." }, origin);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json(400, { ok: false, error: "Bad request" }, origin);
  }
  const fields = readFields(form);
  const check = checkFields(fields);
  if (!check.ok) {
    if (check.silent) {
      console.log(`Contact form: dropped a submission (${check.error})`);
      return json(200, { ok: true }, origin);
    }
    return json(400, { ok: false, error: check.error }, origin);
  }

  const ip = request.headers.get("CF-Connecting-IP");
  if (env.CONTACT_LIMIT) {
    const { success } = await env.CONTACT_LIMIT.limit({ key: ip ?? "unknown" });
    if (!success) return json(429, { ok: false, error: "Too many messages. Please wait a minute and try again." }, origin);
  }

  let human: boolean;
  try {
    human = await verifyTurnstile(env.TURNSTILE_SECRET_KEY, fields.token, ip, hosts);
  } catch (e) {
    console.error(`Contact form: ${(e as Error).message}`);
    return json(503, { ok: false, error: "Verification is unavailable right now. Please try again shortly." }, origin);
  }
  if (!human) return json(400, { ok: false, error: "The verification check failed. Please reload the page and try again." }, origin);

  const cf = (request as Request & { cf?: { country?: string } }).cf;
  const mime = buildMime(
    env.ALERT_EMAIL_TO,
    contactSubject(fields),
    contactBody(fields, { country: cf?.country, userAgent: request.headers.get("User-Agent") ?? undefined, environment: env.ENVIRONMENT }),
    new Date(),
    CONTACT_FROM,
    fields.email,
  );
  try {
    await env.ALERT_EMAIL.send(new EmailMessage(CONTACT_FROM.address, env.ALERT_EMAIL_TO, mime));
  } catch (e) {
    console.error(`Contact form: email failed: ${(e as Error).message}`);
    return json(502, { ok: false, error: "Your message could not be sent. Please try again later." }, origin);
  }
  return json(200, { ok: true }, origin);
}
