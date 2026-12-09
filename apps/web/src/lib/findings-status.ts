import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Actor } from "./actor";
import { appendAudit } from "./audit";
import { publicFinding } from "./findings";
import { ApiError } from "@/lib/api-error";
import { setSpendFindingStatus } from "./spend-pace-store";

const STATUSES = new Set(["open", "confirmed", "dismissed"]);
export type FindingStatus = "open" | "confirmed" | "dismissed";

/** The user's verdict on a finding. Shared by POST /api/v1/findings/{id} and the MCP set_suggestion_status tool. */
export async function setFindingStatus(actor: Actor, id: string, status: unknown) {
  if (typeof status !== "string" || !STATUSES.has(status)) {
    throw new ApiError(400, "bad_request", 'status must be "open", "confirmed" or "dismissed"');
  }
  const db = getDb();
  const [before] = await db
    .select()
    .from(schema.findings)
    .where(and(eq(schema.findings.id, id), eq(schema.findings.userId, actor.userId)))
    .limit(1);
  if (!before) {
    // Spend pace findings live on graph nodes, not in the findings table; their ids are UUIDs too.
    const spend = await setSpendFindingStatus(actor.userId, id, status as FindingStatus);
    if (!spend) throw new ApiError(404, "not_found", "Finding not found");
    await appendAudit({
      actor: actor.label,
      userId: actor.userId,
      action: "finding.status",
      target: `finding:${id}`,
      before: { status: spend.before },
      after: { status, kind: spend.finding.kind, key: `${spend.finding.kind}:${spend.finding.evidence.projectId ?? "team"}:${spend.finding.evidence.day}` },
    });
    return { finding: spend.finding };
  }
  const [after] = await db
    .update(schema.findings)
    .set({ status: status as FindingStatus, updatedAt: new Date() })
    .where(eq(schema.findings.id, id))
    .returning();
  await appendAudit({
    actor: actor.label,
    userId: actor.userId,
    action: "finding.status",
    target: `finding:${id}`,
    before: { status: before.status },
    after: { status: after.status, kind: after.kind, key: after.key },
  });
  return { finding: publicFinding(after) };
}
