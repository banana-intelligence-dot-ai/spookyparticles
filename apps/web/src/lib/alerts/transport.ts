import { lookup } from "node:dns/promises";
import { ADDRESS_REJECTED, allowedUrl, isRestrictedAddress } from "./address";
import { sendEmail, type OutboundEmail, type SendResult } from "./email";
import type { ChannelKind, Notice } from "./channels";

const TIMEOUT_MS = 8_000;

async function post(url: string, init: RequestInit): Promise<{ ok: boolean; reason?: string }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, redirect: "error", signal: ctl.signal });
    return res.ok ? { ok: true } : { ok: false, reason: `http ${res.status}` };
  } catch (err) {
    return { ok: false, reason: (err as Error).name === "AbortError" ? "timeout" : "request failed" };
  } finally {
    clearTimeout(timer);
  }
}

/** One delivery. The target is already decrypted by the caller and never logged. */
export async function deliverTo(kind: ChannelKind, target: string, n: Notice): Promise<{ ok: boolean; reason?: string }> {
  if (kind === "github") return { ok: false, reason: "GitHub jobs are not human alert channels" };
  if (kind !== "email") {
    const url = allowedUrl(kind, target, true);
    if (!url) return { ok: false, reason: ADDRESS_REJECTED };
    if (kind === "ntfy") {
      try {
        const addresses = await lookup(url.hostname, { all: true });
        if (!addresses.length || addresses.some((entry) => isRestrictedAddress(entry.address))) return { ok: false, reason: ADDRESS_REJECTED };
      } catch { return { ok: false, reason: ADDRESS_REJECTED }; }
    }
  }
  const body = n.link ? `${n.text}\n${n.link}` : n.text;
  switch (kind) {
    case "ntfy":
      return post(target, {
        method: "POST",
        headers: {
          Title: n.subject.replace(/[^\x20-\x7e]/g, "").slice(0, 200),
          Priority: n.priority === "high" ? "high" : n.priority === "low" ? "low" : "default",
          Tags: n.priority === "high" ? "rotating_light" : "white_check_mark",
          ...(n.link ? { Click: n.link } : {}),
          "Content-Type": "text/plain; charset=utf-8",
        },
        body: n.text,
      });
    case "slack":
      return post(target, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: `*${n.subject}*\n${body}` }) });
    case "teams":
      return post(target, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "message",
          attachments: [
            {
              contentType: "application/vnd.microsoft.card.adaptive",
              content: {
                $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
                type: "AdaptiveCard",
                version: "1.4",
                body: [
                  { type: "TextBlock", text: n.subject, weight: "Bolder", wrap: true },
                  { type: "TextBlock", text: n.text, wrap: true },
                ],
                actions: n.link ? [{ type: "Action.OpenUrl", title: "Open", url: n.link }] : [],
              },
            },
          ],
        }),
      });
    case "email": {
      const r = await sendEmail({ to: target, subject: n.subject, text: body, html: n.html ?? `<pre style="font:14px/1.5 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;white-space:pre-wrap">${escapeHtml(body)}</pre>` }, sendEmailHttp);
      return r.ok ? { ok: true } : { ok: false, reason: r.reason };
    }
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

async function sendEmailHttp(mail: OutboundEmail, key: string, from: string): Promise<SendResult> {
  let res: Response;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
    });
  } catch (err) {
    return { ok: false, reason: `network: ${(err as Error).message}`.slice(0, 200) };
  }
  if (!res.ok) return { ok: false, reason: `resend ${res.status}`, status: res.status };
  const body = (await res.json().catch(() => ({}))) as { id?: string };
  return { ok: true, id: body.id ?? null };
}
