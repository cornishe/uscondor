/**
 * Pure parts of the contact form (no Workers APIs), so they can be unit tested.
 * The handler is in contact.ts.
 */
export const TURNSTILE_ACTION = "contact";

/** Below this many milliseconds between page script start and submit, it was not a person typing. */
export const MIN_FILL_MS = 3_000;
export const MAX_BODY_BYTES = 16_384;
export const LIMITS = { name: 100, email: 254, message: 5_000, minMessage: 10 } as const;

export interface ContactFields {
  name: string;
  email: string;
  message: string;
  honeypot: string;
  elapsedMs: number;
  token: string;
}

export type Check = { ok: true } | { ok: false; silent: boolean; error: string };

/** Hosts whose pages may post to this Worker. */
export function allowedHosts(environment: string): string[] {
  return environment === "production" ? ["uscondor.org"] : ["staging.uscondor.org"];
}

const EMAIL_RE = /^[^\s@<>()",;:\\[\]]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
// Control characters (including CR and LF) never belong in a name or address; they could forge headers.
const CONTROL = /[\u0000-\u001f\u007f]/;
const CONTROL_ALL = /[\u0000-\u001f\u007f]/g;

export function readFields(form: FormData): ContactFields {
  const get = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : "";
  };
  return {
    name: get("name").replace(CONTROL_ALL, " ").trim(),
    email: get("email").trim(),
    message: get("message").replace(/\r\n?/g, "\n").trim(),
    honeypot: get("website"),
    elapsedMs: Number(get("elapsed")) || 0,
    token: get("cf-turnstile-response"),
  };
}

/** Checks that need no network. Run before spending a rate-limit slot or a Turnstile call. */
export function checkFields(f: ContactFields): Check {
  if (f.honeypot !== "") return { ok: false, silent: true, error: "honeypot" };
  if (f.elapsedMs < MIN_FILL_MS) return { ok: false, silent: true, error: "too fast" };
  if (!f.email || f.email.length > LIMITS.email || CONTROL.test(f.email) || !EMAIL_RE.test(f.email))
    return { ok: false, silent: false, error: "Please enter a valid email address so we can reply." };
  if (f.name.length > LIMITS.name) return { ok: false, silent: false, error: `Please keep your name under ${LIMITS.name} characters.` };
  if (f.message.length < LIMITS.minMessage) return { ok: false, silent: false, error: "Please write a message." };
  if (f.message.length > LIMITS.message)
    return { ok: false, silent: false, error: `Please keep your message under ${LIMITS.message.toLocaleString("en-US")} characters.` };
  if (!f.token) return { ok: false, silent: false, error: "Please complete the verification check." };
  return { ok: true };
}

export function contactSubject(f: ContactFields): string {
  const who = f.name || f.email;
  return `Condor contact: ${who.length > 60 ? who.slice(0, 57) + "..." : who}`;
}

export function contactBody(f: ContactFields, meta: { country?: string | undefined; userAgent?: string | undefined; environment: string }): string {
  return [
    `From: ${f.name || "(no name given)"} <${f.email}>`,
    "",
    f.message,
    "",
    "--",
    "Sent from the contact form on " + (meta.environment === "production" ? "uscondor.org" : `the ${meta.environment} site`) + ".",
    "Reply to this email to answer the sender directly.",
    `Country: ${meta.country ?? "unknown"}. Browser: ${meta.userAgent ?? "unknown"}.`,
  ].join("\n");
}
