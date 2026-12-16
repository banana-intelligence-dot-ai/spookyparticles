/**
 * What the first Vercel install watched, written once and read back as one list.
 *
 * One `first_run_autowatch` event per person, props { connectionId, count, keys }: keys are "projectId:path", one per
 * cron the install saw. The write is guarded by the partial unique index usage_events_first_autowatch_uq, so a retry
 * or a reconnect finds it and writes nothing. The list is the jobs whose identity is in keys and that are not retired,
 * so a move between connections cannot change it, and count equals the list by construction.
 */
import { and, count, eq, gte, isNotNull, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { ApiError } from "@/lib/api-error";
import { retryAllowed } from "@/lib/first-run-state";
import { readVercelInstallMeta } from "@/lib/vercel-integration";
import { MAX_INSTALL_CRONS } from "@/lib/vercel-install-checkins";

export const FIRST_RUN_EVENT = "first_run_autowatch";

/** The identity of one watched cron inside an event: project id, then path. A project id never holds a colon. */
export const cronKey = (projectId: string, path: string) => `${projectId}:${path}`;

/** Writes the one event, once. Returns true when this call wrote it. A count of 0 writes nothing. */
export async function recordFirstRunAutowatch(input: { userId: string; connectionId: string; crons: { projectId: string; path: string }[] }): Promise<boolean> {
  const keys = [...new Set(input.crons.map((c) => cronKey(c.projectId, c.path)))].slice(0, MAX_INSTALL_CRONS);
  if (keys.length === 0) return false;
  try {
    const rows = await getDb()
      .insert(schema.usageEvents)
      .values({ event: FIRST_RUN_EVENT, userId: input.userId, props: { connectionId: input.connectionId, count: keys.length, keys } as never })
      .onConflictDoNothing()
      .returning({ id: schema.usageEvents.id });
    return rows.length > 0;
  } catch (err) {
    // Counting must never fail an install.
    console.warn("[first run] event not recorded", (err as Error).message);
    return false;
  }
}

/** `installId` is the person's active Vercel install connection (the only path v1 handles), or null. */
export type FirstRunWatched = { count: number; jobs: string[]; installId: string | null };
export const NOTHING_WATCHED: FirstRunWatched = { count: 0, jobs: [], installId: null };

/** Pure: the jobs the event names, from the person's jobs. One row per identity by the unique index; the set makes it exact anyway. */
export function watchedFromKeys(keys: string[], jobs: { name: string; vercelProjectId: string | null; path: string | null; status: string }[]): { count: number; jobs: string[] } {
  const wanted = new Set(keys);
  const seen = new Set<string>();
  const names: string[] = [];
  for (const j of jobs) {
    if (j.status === "retired" || !j.vercelProjectId || !j.path) continue;
    const key = cronKey(j.vercelProjectId, j.path);
    if (!wanted.has(key) || seen.has(key)) continue;
    seen.add(key);
    names.push(j.name);
  }
  return { count: names.length, jobs: names };
}

/** The person's first-run result, or nothing. Reads the install connection, the event and the jobs. Never throws. */
export async function readFirstRunWatched(userId: string): Promise<FirstRunWatched> {
  try {
    const db = getDb();
    const [connections, [event]] = await Promise.all([
      db.select({ id: schema.connections.id, scopes: schema.connections.scopes }).from(schema.connections).where(and(eq(schema.connections.userId, userId), eq(schema.connections.provider, "vercel"), eq(schema.connections.status, "active"))),
      db.select({ props: schema.usageEvents.props }).from(schema.usageEvents).where(and(eq(schema.usageEvents.userId, userId), eq(schema.usageEvents.event, FIRST_RUN_EVENT))).limit(1),
    ]);
    const installId = connections.find((c) => readVercelInstallMeta(c.scopes))?.id ?? null;
    const keys = (event?.props as { keys?: unknown } | undefined)?.keys;
    if (!Array.isArray(keys) || keys.length === 0) return { count: 0, jobs: [], installId };
    const jobs = await db
      .select({ name: schema.checkinJobs.name, vercelProjectId: schema.checkinJobs.vercelProjectId, path: schema.checkinJobs.path, status: schema.checkinJobs.status })
      .from(schema.checkinJobs)
      .where(and(eq(schema.checkinJobs.userId, userId), isNotNull(schema.checkinJobs.vercelProjectId), ne(schema.checkinJobs.status, "retired")))
      .orderBy(sql`${schema.checkinJobs.name} asc`);
    return { ...watchedFromKeys(keys.filter((k): k is string => typeof k === "string"), jobs), installId };
  } catch {
    return NOTHING_WATCHED;
  }
}

export const FIRST_RUN_RETRY_EVENT = "first_run_retry";

/** Counts one retry, or throws 429 when the connection already had 3 in the last hour. Count and insert share one advisory lock, so two at once cannot both pass. */
export async function claimFirstRunRetry(userId: string, connectionId: string, nowMs = Date.now()): Promise<void> {
  await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`first-run-retry:${userId}:${connectionId}`}, 0))`);
    const [row] = await tx
      .select({ n: count() })
      .from(schema.usageEvents)
      .where(and(eq(schema.usageEvents.userId, userId), eq(schema.usageEvents.event, FIRST_RUN_RETRY_EVENT), gte(schema.usageEvents.createdAt, new Date(nowMs - 3_600_000)), sql`${schema.usageEvents.props}->>'connectionId' = ${connectionId}`));
    if (!retryAllowed(Number(row?.n ?? 0))) throw new ApiError(429, "retry_limit", "Retried 3 times in the last hour. Try again later.");
    await tx.insert(schema.usageEvents).values({ event: FIRST_RUN_RETRY_EVENT, userId, props: { connectionId } });
  });
}
