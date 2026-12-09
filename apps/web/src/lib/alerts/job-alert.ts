/**
 * The one place a check-in job's alert row is written. A single statement reads the job and inserts:
 * the row exists only if the job row still exists and its alert_mode is not log_only. Callers dispatch only when `id` is set.
 */
import { sql } from "drizzle-orm";
import type { Db } from "@/db";

export type JobAlertRow = { userId: string; jobId: string; kind: "job_quiet" | "job_failed" | "job_recovered" | "job_value"; key: string; to: string; subject: string; payload: Record<string, unknown> };
/** id: the new alert row, if one was written. mode: the job's alert mode at that moment, null when the job is gone. */
export type JobAlertClaim = { id: string | null; found: boolean; mode: string | null };

export async function insertJobAlert(db: Db, a: JobAlertRow): Promise<JobAlertClaim> {
  const result = await db.execute(sql`with job as (
      select alert_mode from "checkin_jobs" where id = ${a.jobId} and user_id = ${a.userId}
    ), ins as (
      insert into "alerts" (user_id, kind, key, channel, "to", subject, payload)
      select ${a.userId}, ${a.kind}, ${a.key}, 'channels', ${a.to}, ${a.subject}, ${JSON.stringify(a.payload)}::jsonb
      from job where alert_mode is distinct from 'log_only'
      on conflict (user_id, key) do nothing
      returning id
    )
    select (select id from ins) as id, exists (select 1 from job) as found, (select alert_mode from job) as alert_mode`);
  const row = (result.rows[0] ?? {}) as { id?: string | null; found?: boolean; alert_mode?: string | null };
  return { id: row.id ?? null, found: row.found === true, mode: row.alert_mode ?? null };
}
