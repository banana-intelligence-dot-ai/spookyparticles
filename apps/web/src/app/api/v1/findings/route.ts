import { desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { publicFinding } from "@/lib/findings";
import { api, json } from "@/lib/http";
import { listSpendFindings } from "@/lib/spend-pace-store";
import { requireActor } from "@/lib/require-actor";

/** GET /api/v1/findings: every finding with its evidence, biggest dollar value first. */
export const GET = api(async (req) => {
  const actor = await requireActor(req);
  const rows = await getDb()
    .select()
    .from(schema.findings)
    .where(eq(schema.findings.userId, actor.userId))
    .orderBy(desc(schema.findings.amountCents), desc(schema.findings.computedAt));
  // Spend pace findings live on graph nodes, not in the findings table; merged, biggest first still holds (the sort is stable).
  const all = [...rows.map(publicFinding), ...(await listSpendFindings(actor.userId))].sort((a, b) => (b.amountCents ?? -1) - (a.amountCents ?? -1));
  return json({ findings: all });
});
