import { deliverToAll, type ChannelKind, type DeliveryResult, type Notice } from "./channels";
import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { appendAudit } from "@/lib/audit";
import { readAlertSettings, type AlertSettings } from "./settings";

/**
 * What a notice is, for the needs_me gate (#102). needs_you: Spooky could not fix it, a person must
 * act. recovered: it came back. update: a repeat, a preview, the digest. test: asked for by the person.
 */
export type PersonClass = "needs_you" | "recovered" | "update" | "test";

export type PersonContext = {
  source: string;
  project: string | null;
  jobId?: string | null;
  kind?: string;
  class: PersonClass;
};

/** Results, or an empty list marked suppressed when the account's notify level held it back. */
export type PersonResults = DeliveryResult[] & { suppressed?: "needs_me" };

type ChannelTestContext = PersonContext & { channel: { kind: ChannelKind; target: string } };
type AllChannelsContext = PersonContext & { channel?: never; unscoped?: boolean; deliveryProject?: string | null };

/** Pure: whether the gate lets this notice through. A failed settings read (null) means needs_you only. */
export function passesGate(cls: PersonClass, kind: string | undefined, settings: AlertSettings | null): boolean {
  if (cls === "needs_you" || cls === "test") return true;
  if (!settings) return false;
  if (settings.notifyLevel === "everything") return true;
  // The digest is its own opt-in: turning it on is asking for it.
  return kind === "daily_digest" && settings.digest;
}

export function deliverToPerson(userId: string, message: Notice, context: ChannelTestContext): Promise<{ ok: boolean; reason?: string }>;
export function deliverToPerson(userId: string, message: Notice, context: AllChannelsContext): Promise<PersonResults>;
export async function deliverToPerson(userId: string, message: Notice, context: ChannelTestContext | AllChannelsContext): Promise<PersonResults | { ok: boolean; reason?: string }> {
  if (context.jobId) {
    let job: { alertMode: "normal" | "fixer_only" | "log_only" | null } | undefined;
    let lookupFailed = false;
    try {
      [job] = await getDb().select({ alertMode: schema.checkinJobs.alertMode }).from(schema.checkinJobs)
        .where(and(eq(schema.checkinJobs.userId, userId), eq(schema.checkinJobs.id, context.jobId))).limit(1);
    } catch {
      lookupFailed = true;
      void appendAudit({ actor: "system:alerts", userId, action: "alert.mode_lookup_failed", target: `checkin:${context.jobId}`, after: { jobId: context.jobId, source: context.source, kind: context.kind ?? null } }).catch(() => {});
    }
    if (!lookupFailed && (!job || job.alertMode === "fixer_only" || job.alertMode === "log_only")) {
      const reason = job ? "suppressed" : "job_missing";
      await appendAudit({ actor: "system:alerts", userId, action: "alert.person_suppressed", target: `checkin:${context.jobId}`, after: { jobId: context.jobId, source: context.source, kind: context.kind ?? null, ...(!job ? { reason } : {}) } });
      return context.channel ? { ok: false, reason } : [];
    }
  }
  if (context.channel) return deliverToAll(userId, message, context.project, context.channel)
    .then(([result]) => ({ ok: result.ok, reason: result.reason }));
  // One gate for every notice to a person. A failed read never goes silent on a real break.
  let settings: AlertSettings | null = null;
  try {
    settings = await readAlertSettings(userId);
  } catch {
    settings = null;
  }
  if (!passesGate(context.class, context.kind, settings)) {
    try {
      await appendAudit({ actor: "system:alerts", userId, action: "alert.person_suppressed", target: context.jobId ? `checkin:${context.jobId}` : `alert:${context.kind ?? context.source}`, after: { reason: "needs_me", class: context.class, source: context.source, kind: context.kind ?? null, ...(context.jobId ? { jobId: context.jobId } : {}) } });
    } catch { /* a lost audit line never turns a held notice into a sent one */ }
    return Object.assign([] as DeliveryResult[], { suppressed: "needs_me" as const });
  }
  const opts = { accountEmail: settings?.accountEmail ?? true };
  if (context.unscoped) return deliverToAll(userId, message, undefined, undefined, opts);
  return deliverToAll(userId, message, "deliveryProject" in context ? context.deliveryProject : context.project, undefined, opts);
}

/**
 * The caller's record of a suppressed notice: no sent_at, no error, so it is never a failed send
 * and nothing retries it. payload.suppressed says why.
 */
export async function markSuppressed(alertId: string, extra: Record<string, unknown> = {}): Promise<void> {
  await getDb().update(schema.alerts)
    .set({ sentAt: null, error: null, payload: sql`${schema.alerts.payload} || ${JSON.stringify({ ...extra, suppressed: "needs_me" })}::jsonb` })
    .where(eq(schema.alerts.id, alertId));
}
