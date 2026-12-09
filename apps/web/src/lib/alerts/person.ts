import { deliverToAll, type ChannelKind, type DeliveryResult, type Notice } from "./channels";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { appendAudit } from "@/lib/audit";

export type PersonContext = {
  source: string;
  project: string | null;
  jobId?: string | null;
  kind?: string;
};

type ChannelTestContext = PersonContext & { channel: { kind: ChannelKind; target: string } };
type AllChannelsContext = PersonContext & { channel?: never; unscoped?: boolean; deliveryProject?: string | null };

export function deliverToPerson(userId: string, message: Notice, context: ChannelTestContext): Promise<{ ok: boolean; reason?: string }>;
export function deliverToPerson(userId: string, message: Notice, context: AllChannelsContext): Promise<DeliveryResult[]>;
export async function deliverToPerson(userId: string, message: Notice, context: ChannelTestContext | AllChannelsContext): Promise<DeliveryResult[] | { ok: boolean; reason?: string }> {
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
  if (context.unscoped) return deliverToAll(userId, message);
  return deliverToAll(userId, message, "deliveryProject" in context ? context.deliveryProject : context.project);
}
