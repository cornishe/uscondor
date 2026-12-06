/**
 * Alert email through Cloudflare Email Routing's send_email binding.
 * The recipient comes from the ALERT_EMAIL_TO secret and must be a verified
 * destination address on the account.
 */
import { EmailMessage } from "cloudflare:email";

export const ALERT_FROM = "alerts@uscondor.org";

/** Encode a header value as RFC 2047 UTF-8 if it is not plain ASCII. */
export function headerText(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(s)))}?=`;
}

export interface Sender {
  name: string;
  address: string;
}

export const ALERT_SENDER: Sender = { name: "Condor alerts", address: ALERT_FROM };

export function buildMime(
  to: string,
  subject: string,
  body: string,
  now: Date,
  from: Sender = ALERT_SENDER,
  replyTo?: string,
): string {
  return [
    `From: ${headerText(from.name)} <${from.address}>`,
    `To: <${to}>`,
    ...(replyTo ? [`Reply-To: <${replyTo}>`] : []),
    `Subject: ${headerText(subject)}`,
    `Date: ${now.toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@uscondor.org>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    body.replace(/\r?\n/g, "\r\n"),
  ].join("\r\n");
}

export async function sendAlert(
  binding: SendEmail | undefined,
  to: string | undefined,
  subject: string,
  body: string,
  now: Date,
): Promise<boolean> {
  if (!binding || !to) {
    console.warn(`Alert not sent (email not configured): ${subject}\n${body}`);
    return false;
  }
  await binding.send(new EmailMessage(ALERT_FROM, to, buildMime(to, subject, body, now)));
  return true;
}
