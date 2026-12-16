/**
 * Spooky's own jobs report to Spooky. A step inside the watcher (the X post, the onboarding check)
 * pings its check-in by name under the admin accounts (SP_ADMIN_EMAILS), so a down or late one
 * pages us like any customer's job and starts the fix job. Never throws; never logs a link.
 */
import { and, eq, inArray, ne } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { recordPingById } from "@/lib/checkins";
import { adminEmails, adminUserIds } from "@/lib/admin";

export { adminEmails } from "@/lib/admin";

export const UNCLAIMED_CHECKIN_NAME = "Unclaimed check-in links under 80% of the cap";

/** Ok or fail ping, with a short reason, to every non-retired check-in with this name on an admin account. True when at least one ping was recorded. */
export async function pingOwnCheckin(name: string, ok: boolean, note: string, nowMs: number): Promise<boolean> {
  const tag = `[own check-in "${name}"]`;
  try {
    if (adminEmails().length === 0) { console.warn(tag, "not pinged: no admin emails set"); return false; }
    const db = getDb();
    const ids = await adminUserIds();
    const jobs = ids.length === 0 ? [] : await db.select({ id: schema.checkinJobs.id }).from(schema.checkinJobs)
      .where(and(inArray(schema.checkinJobs.userId, ids), eq(schema.checkinJobs.name, name), ne(schema.checkinJobs.status, "retired")));
    if (jobs.length === 0) { console.warn(tag, "not pinged: no check-in by that name"); return false; }
    let recorded = false;
    for (const job of jobs) {
      const r = await recordPingById(job.id, ok ? "ok" : "fail", note.slice(0, 200), nowMs);
      if (r.ok) recorded = true;
      else console.warn(tag, "ping refused:", r.reason);
    }
    return recorded;
  } catch (err) {
    console.warn(tag, "not pinged:", (err as Error).message.slice(0, 160));
    return false;
  }
}
