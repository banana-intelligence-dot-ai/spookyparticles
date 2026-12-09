/**
 * Email formatting and configuration for the alert transport.
 * No key, no sending: `sendEmail` returns { ok: false, reason: "not_configured" }
 * and the caller records that instead of failing a sync.
 */

export type OutboundEmail = { to: string; subject: string; text: string; html: string };
export type SendResult = { ok: true; id: string | null } | { ok: false; reason: string; status?: number };

import { POSTAL_STREET } from "@/lib/postal-address";

export { POSTAL_STREET };

/** Banana Intelligence's one public postal address (its registered agent), on every email. */
export const POSTAL_ADDRESS = `Banana Intelligence LLC, ${POSTAL_STREET}`;

/** Every email ends with the sender's postal address, in text and HTML alike. */
export function withPostalFooter(mail: OutboundEmail): OutboundEmail {
  const footer = `<p style="margin:16px 0 0;color:#6f7177;font-size:12px">${POSTAL_ADDRESS}</p>`;
  const html = /<\/body>/i.test(mail.html) ? mail.html.replace(/<\/body>/i, `${footer}</body>`) : mail.html + footer;
  return { ...mail, text: `${mail.text}\n\n${POSTAL_ADDRESS}`, html };
}

export { mailerConfigured } from "./email-config";

export type EmailTransport = (mail: OutboundEmail, key: string, from: string) => Promise<SendResult>;

export async function sendEmail(mail: OutboundEmail, transport: EmailTransport, env: Record<string, string | undefined> = process.env): Promise<SendResult> {
  const key = env.RESEND_API_KEY;
  const from = env.SP_ALERT_FROM;
  if (!key || !from) return { ok: false, reason: "not_configured" };
  const out = withPostalFooter(mail);
  return transport(out, key, from);
}
