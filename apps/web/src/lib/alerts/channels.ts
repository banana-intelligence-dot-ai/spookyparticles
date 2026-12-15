/**
 * Where an alert goes: ntfy (a phone), Slack or Microsoft Teams (a webhook), or email.
 * Each delivery is one HTTP call with a timeout; nothing here throws. Targets are the
 * user's own topic, webhook URL or address, encrypted at rest and shown masked.
 */
import { and, count, eq, gte } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { appendAudit } from "@/lib/audit";
import { decrypt, encrypt } from "@/lib/crypto";
import { pagerEnabled } from "@/lib/pager";
import { appUrl } from "@/lib/env";
import { ApiError } from "@/lib/api-error";
import type { Actor } from "@/lib/actor";
import { allowedUrl } from "./address";
import { deliverTo as sendToChannel } from "./transport";

export { isRestrictedAddress } from "./address";
export { deliverTo } from "./transport";

export type ChannelKind = "ntfy" | "slack" | "teams" | "email" | "github";
export type Notice = { subject: string; text: string; html?: string; link?: string | null; priority?: "high" | "default" | "low" };
export type DeliveryResult = { kind: ChannelKind; label: string; ok: boolean; reason?: string };

/** Accept and normalize a target for a kind, or say why not. Never returns the raw secret in the error. */
export function validateTarget(kind: ChannelKind, raw: string): { ok: true; target: string; label: string } | { ok: false; reason: string } {
  const v = raw.trim();
  switch (kind) {
    case "github":
      if (!pagerEnabled()) return { ok: false, reason: "The GitHub pager is not switched on yet." };
      return /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(v)
        ? { ok: true, target: v, label: `GitHub job: ${v}` }
        : { ok: false, reason: "GitHub needs owner/repo" };
    case "ntfy": {
      // A bare topic on ntfy.sh, or a full URL to a topic on any ntfy server.
      if (/^[A-Za-z0-9_-]{20,64}$/.test(v)) return { ok: true, target: `https://ntfy.sh/${v}`, label: `ntfy.sh/${v.slice(0, 3)}…` };
      const u = allowedUrl("ntfy", v);
      return u ? { ok: true, target: u.toString(), label: `${u.hostname}/${u.pathname.slice(1, 4)}…` } : { ok: false, reason: "ntfy needs a topic of 20 to 64 letters, digits, hyphens or underscores, or a safe https topic URL" };
    }
    case "slack": {
      if (!allowedUrl("slack", v)) return { ok: false, reason: "Slack needs an incoming webhook URL from hooks.slack.com" };
      return { ok: true, target: v, label: "Slack webhook" };
    }
    case "teams": {
      if (!allowedUrl("teams", v)) return { ok: false, reason: "Teams needs the https URL of a Workflows or Incoming Webhook" };
      return { ok: true, target: v, label: "Teams webhook" };
    }
    case "email": {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || v.length > 200) return { ok: false, reason: "That is not an email address" };
      const [user, host] = v.toLowerCase().split("@");
      return { ok: true, target: v.toLowerCase(), label: `${user.slice(0, 2)}…@${host}` };
    }
  }
}

export type ChannelView = { id: string; kind: ChannelKind; label: string; project: string | null; enabled: boolean; lastOkAt: string | null; lastError: string | null; createdAt: string };

export function cleanChannelProject(raw: unknown): string | null {
  return typeof raw === "string" ? raw.trim().slice(0, 120) || null : null;
}

export function matchesProject(channelProject: string, alertProject: string | null | undefined): boolean {
  const channel = channelProject.trim().toLowerCase();
  const alert = alertProject?.trim().toLowerCase();
  if (!channel || !alert) return false;
  if (channel === alert) return true;
  const a = channel.split("/");
  const b = alert.split("/");
  return a.length === 2 && b.length === 1 && a[1] === b[0] || b.length === 2 && a.length === 1 && b[1] === a[0];
}

export async function listChannels(userId: string): Promise<ChannelView[]> {
  const rows = await getDb().select().from(schema.alertChannels).where(eq(schema.alertChannels.userId, userId)).orderBy(schema.alertChannels.createdAt);
  return rows.map((r) => ({ id: r.id, kind: r.kind, label: r.label, project: r.project, enabled: r.enabled, lastOkAt: r.lastOkAt?.toISOString() ?? null, lastError: r.lastError, createdAt: r.createdAt.toISOString() }));
}

export async function addChannel(userId: string, kind: ChannelKind, raw: string, project: string | null = null, actor = `user:${userId}`): Promise<{ ok: true; channel: ChannelView } | { ok: false; reason: string }> {
  const v = validateTarget(kind, raw);
  if (!v.ok) return v;
  const sealed = encrypt(v.target);
  const [row] = await getDb()
    .insert(schema.alertChannels)
    .values({ userId, kind, label: v.label, project, encryptedTarget: sealed.ciphertext, keyId: sealed.keyId })
    .returning();
  // Audit the channel id and kind only, never the secret address.
  await appendAudit({ actor, userId, action: "alert_channel.added", target: `alert_channel:${row.id}`, after: { kind: row.kind } });
  return { ok: true, channel: { id: row.id, kind: row.kind, label: row.label, project: row.project, enabled: row.enabled, lastOkAt: null, lastError: null, createdAt: row.createdAt.toISOString() } };
}

export async function updateChannelProject(userId: string, id: string, project: string | null, actor = `user:${userId}`): Promise<ChannelView | null> {
  const [row] = await getDb().update(schema.alertChannels).set({ project }).where(and(eq(schema.alertChannels.userId, userId), eq(schema.alertChannels.id, id))).returning();
  if (!row) return null;
  await appendAudit({ actor, userId, action: "alert_channel.updated", target: `alert_channel:${id}`, after: { project } });
  return { id: row.id, kind: row.kind, label: row.label, project: row.project, enabled: row.enabled, lastOkAt: row.lastOkAt?.toISOString() ?? null, lastError: row.lastError, createdAt: row.createdAt.toISOString() };
}

export async function removeChannel(userId: string, id: string, actor = `user:${userId}`): Promise<boolean> {
  const r = await getDb().delete(schema.alertChannels).where(and(eq(schema.alertChannels.userId, userId), eq(schema.alertChannels.id, id))).returning({ id: schema.alertChannels.id });
  if (r.length > 0) await appendAudit({ actor, userId, action: "alert_channel.removed", target: `alert_channel:${id}` });
  return r.length > 0;
}

const TESTS_PER_HOUR = 10;

export async function testChannel(actor: Actor, id: string) {
  const [c] = await getDb().select().from(schema.alertChannels).where(and(eq(schema.alertChannels.userId, actor.userId), eq(schema.alertChannels.id, id))).limit(1);
  if (!c) throw new ApiError(404, "not_found", "No such channel");
  // A test goes to an address the caller chose, so cap it: a looping agent must not turn this into a mail cannon.
  const [recent] = await getDb().select({ n: count() }).from(schema.auditLog)
    .where(and(eq(schema.auditLog.userId, actor.userId), eq(schema.auditLog.action, "alert_channel.tested"), gte(schema.auditLog.createdAt, new Date(Date.now() - 3_600_000))));
  if ((recent?.n ?? 0) >= TESTS_PER_HOUR) throw new ApiError(429, "too_many_tests", `At most ${TESTS_PER_HOUR} test notices an hour. Try again later.`);
  const { deliverToPerson } = await import("./person");
  const r = await deliverToPerson(actor.userId, {
    subject: "Spooky Particles: test alert",
    text: "This is what a quiet-job or failed-deploy alert looks like here. Nothing is wrong.",
    link: new URL("/app/jobs", appUrl()).toString(),
    priority: "default",
  }, { source: "channel_test", project: c.project, kind: "channel_test", class: "test", channel: { kind: c.kind, target: decrypt(c.encryptedTarget) } });
  await getDb().update(schema.alertChannels).set(r.ok ? { lastOkAt: new Date(), lastError: null } : { lastError: (r.reason ?? "failed").slice(0, 120) }).where(eq(schema.alertChannels.id, id));
  await appendAudit({ actor: actor.label, userId: actor.userId, action: "alert_channel.tested", target: `alert_channel:${id}`, after: { ok: r.ok } });
  if (!r.ok) throw new ApiError(502, "delivery_failed", `The channel did not accept it: ${r.reason ?? "unknown"}`);
  return { sent: true };
}

/**
 * Send to every enabled channel the user has. With none, email the account address, unless the
 * person turned that off (then nothing is sent, and the settings screen says so), and only when
 * that address is verified (else reason email_unverified). Returns one result per channel for the alerts row.
 */
export async function deliverToAll(userId: string, n: Notice, project?: string | null, channel?: { kind: ChannelKind; target: string }, opts: { accountEmail?: boolean } = {}): Promise<DeliveryResult[]> {
  if (channel) {
    const r = await sendToChannel(channel.kind, channel.target, n);
    return [{ kind: channel.kind, label: "channel test", ok: r.ok, reason: r.reason }];
  }
  const db = getDb();
  const channels = (await db.select().from(schema.alertChannels).where(and(eq(schema.alertChannels.userId, userId), eq(schema.alertChannels.enabled, true))))
    .filter((c) => c.kind !== "github" && (c.project === null || matchesProject(c.project, project)));
  const results: DeliveryResult[] = [];
  if (!channels.length) {
    if (opts.accountEmail === false) return results;
    const [u] = await db.select({ email: schema.user.email, emailVerified: schema.user.emailVerified }).from(schema.user).where(eq(schema.user.id, userId)).limit(1);
    if (u?.email && u.emailVerified !== true) {
      // Never mail an address the provider did not verify: it may belong to someone else.
      results.push({ kind: "email", label: "account email", ok: false, reason: "email_unverified" });
    } else if (u?.email) {
      const r = await sendToChannel("email", u.email, n);
      results.push({ kind: "email", label: "account email", ok: r.ok, reason: r.reason });
    }
    return results;
  }
  for (const c of channels) {
    let target: string;
    try {
      target = decrypt(c.encryptedTarget);
    } catch {
      results.push({ kind: c.kind, label: c.label, ok: false, reason: "could not read target" });
      continue;
    }
    const r = await sendToChannel(c.kind, target, n);
    results.push({ kind: c.kind, label: c.label, ok: r.ok, reason: r.reason });
    await db
      .update(schema.alertChannels)
      .set(r.ok ? { lastOkAt: new Date(), lastError: null } : { lastError: (r.reason ?? "failed").slice(0, 120) })
      .where(eq(schema.alertChannels.id, c.id));
  }
  return results;
}
