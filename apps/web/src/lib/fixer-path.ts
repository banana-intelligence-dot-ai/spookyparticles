/**
 * Whether something other than the person can fix a break in this project: a coding agent that is
 * listening for it (agent-listening.ts, with agent first on), or a GitHub channel that runs
 * spooky-fix for it. Quiet on failure: false, so the person hears at once.
 */
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { matchesProject } from "@/lib/alerts/channels";
import { pagerEnabled } from "@/lib/pager";
import { shouldDeferToAgent } from "@/lib/agent-first";

export async function fixerPath(userId: string, project: string | null): Promise<boolean> {
  if (!project) return false;
  try {
    if (pagerEnabled()) {
      const channels = await getDb().select({ project: schema.alertChannels.project }).from(schema.alertChannels)
        .where(and(eq(schema.alertChannels.userId, userId), eq(schema.alertChannels.kind, "github"), eq(schema.alertChannels.enabled, true)));
      if (channels.some((c) => c.project && matchesProject(c.project, project))) return true;
    }
    return await shouldDeferToAgent(userId, project);
  } catch {
    return false;
  }
}
