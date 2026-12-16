/** Database work for Vercel schedule discovery and the five minute watcher. */
import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { recordPing, sweepQuietJobs, type StoredJobStatus } from "@/lib/checkins";
import { getAccessToken } from "@/lib/connections";
import { randomToken } from "@/lib/crypto";
import type { VercelScope } from "@/lib/providers/vercel";
import { queryRequestCounts } from "@/lib/providers/vercel-query";
import { expectedOfSchedules, joinSchedules, nextOfSchedules, schedulePeriodOf, tightestSchedule } from "@/lib/schedule-list";
import { decideRuns, nextRun, type Schedule } from "@/lib/vercel-schedules";

type HistoryResult = Awaited<ReturnType<typeof queryRequestCounts>>;
type HistoryCandidate = { id: string; scopes: string[]; status: string; encryptedAccessToken: string | null };

/** A query is made only for the returned try ID. Refusals advance; transient failures stop. */
export function historyChoice(currentId: string, connections: HistoryCandidate[], attempts: { id: string; result: HistoryResult }[]):
  { kind: "try" | "ok"; id: string } | { kind: "not_readable" | "unavailable" } {
  const last = attempts.at(-1);
  if (last?.result.ok) return { kind: "ok", id: last.id };
  if (last && !last.result.ok && last.result.reason === "unavailable") return { kind: "unavailable" };
  const alternatives = connections
    .filter((c) => c.id !== currentId && c.status === "active" && c.encryptedAccessToken)
    .sort((a, b) => Number(a.scopes.some((s) => s.startsWith("vercel-install:"))) - Number(b.scopes.some((s) => s.startsWith("vercel-install:"))))
    .slice(0, 3);
  const order = [currentId, ...alternatives.map((c) => c.id)];
  const next = order[attempts.length];
  return next ? { kind: "try", id: next } : { kind: "not_readable" };
}

export function scheduleConnectionId(prior: { vercelConnectionId: string | null; evidenceState: string | null } | undefined, activeIds: Set<string>, syncingId: string): string {
  return prior?.evidenceState === "ok" && prior.vercelConnectionId && activeIds.has(prior.vercelConnectionId)
    ? prior.vercelConnectionId : syncingId;
}

export function scheduleSyncStatus(prior: StoredJobStatus | undefined, shouldPause: boolean, restart: boolean): StoredJobStatus {
  if (prior === "retired") return "retired";
  return shouldPause ? "paused" : restart ? "up" : prior ?? "up";
}

/** Missing means removed only after every schedule source was read successfully. */
export function shouldPauseMissingSchedule(job: { status: string; externalRef: string | null }, refs: Set<string>, schedulesKnown: boolean): boolean {
  return schedulesKnown && job.status !== "retired" && job.externalRef !== null && !refs.has(job.externalRef);
}

/** Marks a pause the sync made, so the sync may lift it and never lifts a person's. */
const AUTO_NOTE = "auto:";

/**
 * A job whose history cannot be read has no evidence behind it. Unless its owner has sent a
 * check-in since the last good read, it must wait silently for one: never alert on silence
 * we cannot see. Found live 2026-11-10: such a job was alerting "still quiet" every period.
 */
export function mustWaitForCheckIn(job: { lastPingAt: Date | null; lastEvidenceCheckedAt: Date | null }): boolean {
  return !job.lastPingAt || !job.lastEvidenceCheckedAt || job.lastPingAt.getTime() <= job.lastEvidenceCheckedAt.getTime();
}

type OwnedJob = { id: string; externalRef: string | null; path: string | null; status: string };

/**
 * Which job a listed schedule belongs to: its own (same ref), or a job on the same path whose ref is no longer listed (a schedule renamed
 * on the same path, adopted by id so the cron stays watched), or nobody's. A path an install job holds, a path already taken in this pass,
 * and a path held by a job whose ref is still listed are left alone: one watched cron per project and path.
 */
export function scheduleOwner<J extends OwnedJob>(existing: J[], claimedPaths: Set<string | null>, listedRefs: Set<string>, externalRef: string, path: string, seenPaths: Set<string>): { kind: "skip" } | { kind: "own"; job: J | undefined; adopt: J | null; keepRef?: boolean } {
  const own = existing.find((j) => j.externalRef === externalRef);
  if (seenPaths.has(path) || (!own && claimedPaths.has(path))) return { kind: "skip" };
  if (own && own.status !== "retired") return { kind: "own", job: own, adopt: null };
  const holder = existing.find((j) => j !== own && j.path === path && j.status !== "retired");
  // A retired job never wins over a live one. If a retired job holds the new ref, the live job is adopted and keeps its old ref (the ref is taken).
  if (own) return holder && (holder.externalRef === null || !listedRefs.has(holder.externalRef)) ? { kind: "own", job: holder, adopt: holder, keepRef: true } : { kind: "own", job: own, adopt: null };
  if (!holder) return { kind: "own", job: undefined, adopt: null };
  if (holder.externalRef !== null && listedRefs.has(holder.externalRef)) return { kind: "skip" };
  return { kind: "own", job: holder, adopt: holder };
}

/**
 * Which live job keeps a path when the rows made before the path index hold more than one for its schedules: the one with the newest
 * check-in, then the newest evidence read, then the lowest id, so the choice is the same on every sync. Returns that job's ref.
 */
export function keeper(existing: { id: string; externalRef: string | null; status: string; lastPingAt: Date | null; lastEvidenceCheckedAt: Date | null }[], groupRefs: string[]): string | undefined {
  const t = (d: Date | null) => d?.getTime() ?? 0;
  return existing.filter((j) => j.status !== "retired" && j.externalRef !== null && groupRefs.includes(j.externalRef))
    .sort((a, b) => t(b.lastPingAt) - t(a.lastPingAt) || t(b.lastEvidenceCheckedAt) - t(a.lastEvidenceCheckedAt) || (a.id < b.id ? -1 : 1))[0]?.externalRef ?? undefined;
}

export async function syncScheduleJobs(input: { userId: string; connectionId: string; projectId: string; projectName: string; scopeId: string; deploymentId: string | null; hasProduction: boolean; schedules: Schedule[]; schedulesKnown: boolean }) {
  const db = getDb();
  const all = await db.select().from(schema.checkinJobs).where(and(eq(schema.checkinJobs.userId, input.userId), eq(schema.checkinJobs.vercelProjectId, input.projectId)));
  const existing = all.filter((j) => j.source === "vercel");
  // One watched cron is one project and path (checkin_jobs_user_vercel_cron_uq): a second schedule on a path folds into the first,
  // a path another job already watches (an install's) is left to that job, and a job whose schedule was renamed on the same path is adopted by id.
  const claimed = new Set(all.filter((j) => j.source !== "vercel" && j.status !== "retired").map((j) => j.path));
  const activeConnections = await db.select({ id: schema.connections.id }).from(schema.connections).where(and(
    eq(schema.connections.userId, input.userId), eq(schema.connections.provider, "vercel"), eq(schema.connections.status, "active"),
  ));
  const activeIds = new Set(activeConnections.map((c) => c.id));
  const refs = new Set<string>();
  let pathConflicts = 0;
  const listedRefs = new Set(input.schedules.map((s) => `${input.projectId}:${s.path}:${s.name}`));
  const seenPaths = new Set<string>();
  const adopted = new Set<string>();
  // One job per path watches the union of that path's schedules (see schedule-list.ts).
  const groups = new Map<string, Schedule[]>();
  for (const s of input.schedules) groups.set(s.path, [...(groups.get(s.path) ?? []), s]);
  for (const [path, group] of groups) {
    const groupRefs = group.map((s) => `${input.projectId}:${s.path}:${s.name}`);
    for (const ref of groupRefs) refs.add(ref);
    // The job that already watches one of the path's schedules keeps the path; otherwise the first listed schedule names it.
    const externalRef = keeper(existing, groupRefs) ?? groupRefs[0];
    const s = group[groupRefs.indexOf(externalRef)];
    const owner = scheduleOwner(existing, claimed, listedRefs, externalRef, path, seenPaths);
    if (owner.kind === "skip") continue;
    seenPaths.add(path);
    if (owner.adopt) adopted.add(owner.adopt.id);
    const timeZone = s.timeZone ?? "UTC";
    const storedSchedule = group.length === 1 ? s.schedule : joinSchedules(group, s.timeZone);
    const tight = tightestSchedule(storedSchedule, timeZone, Date.now());
    const first = nextOfSchedules(storedSchedule, Date.now(), timeZone);
    const periodMinutes = group.length === 1 ? schedulePeriodOf(s.schedule, timeZone, Date.now()) : tight.periodMinutes;
    const graceMinutes = (periodMinutes >= 1440 ? 65 : 10) + Math.max(...group.map((g) => g.jitterMinutes));
    const prior = owner.job;
    const changed = prior?.schedule !== storedSchedule || prior?.path !== s.path || prior?.timeZone !== s.timeZone;
    // Only a pause the sync made itself is lifted by the sync. A person's pause stays a pause.
    const shouldPause = first === null || !input.hasProduction;
    const autoPaused = prior?.status === "paused" && (prior.lastNote ?? "").startsWith(AUTO_NOTE);
    const restart = !prior || changed || autoPaused;
    const nextDueAt = first === null ? null : restart ? new Date(first) : prior.nextDueAt;
    const status = scheduleSyncStatus(prior?.status, shouldPause, restart);
    const values = {
      name: `${input.projectName}: ${path}`,
      project: input.projectName,
      path,
      schedule: storedSchedule,
      timeZone: s.timeZone,
      requestMethod: s.method,
      periodMinutes,
      graceMinutes,
      nextDueAt,
      status,
      vercelConnectionId: scheduleConnectionId(prior, activeIds, input.connectionId),
      vercelProjectId: input.projectId,
      vercelScopeId: input.scopeId,
      vercelDeploymentId: input.deploymentId,
      lastEvidenceCheckedAt: changed ? null : prior?.lastEvidenceCheckedAt ?? null,
      evidenceState: changed ? null : prior?.evidenceState ?? null,
      missCount: changed ? 0 : prior?.missCount ?? 0,
      lastPingAt: changed ? null : prior?.lastPingAt ?? null,
      lastPingKind: changed ? null : prior?.lastPingKind ?? null,
      lastNote: shouldPause ? `${AUTO_NOTE} no production deployment, or the schedule was not understood` : restart ? null : prior.lastNote,
      updatedAt: new Date(),
    };
    try {
      if (owner.adopt) await db.update(schema.checkinJobs).set(owner.keepRef ? values : { ...values, externalRef }).where(eq(schema.checkinJobs.id, owner.adopt.id));
      else await db.insert(schema.checkinJobs).values({ userId: input.userId, source: "vercel", externalRef, token: randomToken(18), ...values })
        .onConflictDoUpdate({ target: [schema.checkinJobs.userId, schema.checkinJobs.externalRef], set: values });
    } catch (error) {
      // Safety net: the one-job-per-path index should never fire now that a path's schedules fold into one job, but if it does
      // (a row we did not expect), skip that path so it can never break a user's whole sync. Counted and logged with counts only.
      if (!isPathConflict(error)) throw error;
      pathConflicts++;
      continue;
    }
    // Rows made before the path index can hold one job per schedule of this path. One keeps the path (it now watches all of them); the rest are
    // paused by the sync, never retired, so nothing is lost and nothing double-alerts.
    const keptId = owner.job?.id;
    for (const j of existing) if (keptId && j.id !== keptId && j.id !== owner.adopt?.id && j.status !== "retired" && j.status !== "paused" && j.externalRef !== null && groupRefs.includes(j.externalRef)) {
      await db.update(schema.checkinJobs).set({ status: "paused", lastNote: `${AUTO_NOTE} folded into the job that watches every schedule of this path`, updatedAt: new Date() }).where(eq(schema.checkinJobs.id, j.id));
    }
  }
  if (pathConflicts > 0) console.warn(`vercel-watch: skipped ${pathConflicts} schedule(s) sharing a path with a watched job`);
  for (const j of existing) if (!adopted.has(j.id) && shouldPauseMissingSchedule(j, refs, input.schedulesKnown)) {
    await db.update(schema.checkinJobs).set({ status: "paused", lastNote: `${AUTO_NOTE} schedule removed from the project`, updatedAt: new Date() }).where(eq(schema.checkinJobs.id, j.id));
  }
  return { pathConflicts };
}

/** True only for the one-job-per-project-and-path index (migration 0039), never for any other unique violation. */
export function isPathConflict(error: unknown): boolean {
  const e = error as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } } | null;
  const row = e?.code === "23505" ? e : e?.cause?.code === "23505" ? e.cause : null;
  return row?.constraint === "checkin_jobs_user_vercel_cron_uq";
}

/** One request-history query per project, with up to three fallback credentials after a refusal. */
export async function sweepVercelSchedules(nowMs = Date.now()): Promise<{ checked: number; unavailable: number }> {
  const db = getDb();
  const jobs = await db.select().from(schema.checkinJobs).where(and(eq(schema.checkinJobs.source, "vercel"), inArray(schema.checkinJobs.status, ["up", "late", "down", "new"])));
  const connections = await db.select().from(schema.connections).where(and(eq(schema.connections.provider, "vercel"), eq(schema.connections.status, "active")));
  const groups = new Map<string, typeof jobs>();
  for (const job of jobs) {
    if (!job.vercelConnectionId || !job.vercelProjectId || !job.schedule || !job.path) continue;
    const key = `${job.userId}:${job.vercelProjectId}`;
    groups.set(key, [...(groups.get(key) ?? []), job]);
  }
  let checked = 0;
  let unavailable = 0;
  for (const group of groups.values()) {
    const first = group[0];
    const scopeKey = first.vercelScopeId ?? "team:scoped";
    const scope: VercelScope = { kind: scopeKey.startsWith("user:") ? "user" : "team", id: scopeKey.slice(scopeKey.indexOf(":") + 1), slug: "", name: "" };
    const fromMs = Math.min(nowMs - 1, Math.max(nowMs - 2 * 60 * 60_000, Math.min(...group.map((j) => j.nextDueAt?.getTime() ?? nowMs - 10 * 60_000)) - 2 * 60_000));
    const paths = [...new Set(group.map((j) => j.path!.split("?")[0]))];
    const attempts: { id: string; result: HistoryResult }[] = [];
    const candidates = connections.filter((c) => c.userId === first.userId);
    let choice = historyChoice(first.vercelConnectionId!, candidates, attempts);
    while (choice.kind === "try") {
      const id = choice.id;
      let result: HistoryResult;
      try {
        const token = await getAccessToken(id);
        result = await queryRequestCounts(token, scope, first.vercelProjectId!, paths, fromMs, nowMs);
      } catch { result = { ok: false, reason: "unavailable" }; }
      attempts.push({ id, result });
      choice = historyChoice(first.vercelConnectionId!, candidates, attempts);
    }
    if (choice.kind === "ok") {
      for (const job of group) if (job.vercelConnectionId !== choice.id) {
        await db.update(schema.checkinJobs).set({ vercelConnectionId: choice.id, updatedAt: new Date(nowMs) }).where(eq(schema.checkinJobs.id, job.id));
      }
    }
    const result = attempts.at(-1)?.result ?? { ok: false as const, reason: "unavailable" as const };
    if (!result.ok) {
      unavailable++;
      for (const job of group) {
        // Refused: the job stops being judged on a schedule we cannot see and waits for a check-in.
        const silent = result.reason === "not_readable" && mustWaitForCheckIn(job);
        await db.update(schema.checkinJobs).set(silent
          // lastEvidenceCheckedAt marks this reset, so a check-in sent after it is recognised as the owner's.
          ? { evidenceState: result.reason, status: "new", nextDueAt: null, missCount: 0, lastEvidenceCheckedAt: new Date(nowMs), updatedAt: new Date(nowMs) }
          : { evidenceState: result.reason }).where(eq(schema.checkinJobs.id, job.id));
      }
      continue;
    }
    const evidence = result.evidence;
    for (const job of group) {
      // History just became readable (first read, or a token was added): start clean from the next run.
      if ((job.evidenceState && job.evidenceState !== "ok") || !job.nextDueAt) {
        const next = nextOfSchedules(job.schedule!, nowMs, job.timeZone ?? "UTC");
        await db.update(schema.checkinJobs).set({ nextDueAt: next === null ? null : new Date(next), lastEvidenceCheckedAt: new Date(nowMs), evidenceState: "ok", status: "up", missCount: 0, updatedAt: new Date(nowMs) }).where(eq(schema.checkinJobs.id, job.id));
        continue;
      }
      let cursor = job.nextDueAt!.getTime();
      if (cursor < nowMs - 6 * 60 * 60_000 + 2 * 60_000) {
        const safeDue = nextOfSchedules(job.schedule!, fromMs + 2 * 60_000 - 1, job.timeZone ?? "UTC");
        if (safeDue === null) continue;
        cursor = safeDue;
        await db.update(schema.checkinJobs).set({ nextDueAt: new Date(cursor), updatedAt: new Date(nowMs) }).where(eq(schema.checkinJobs.id, job.id));
      }
      const expected = expectedOfSchedules(job.schedule!, cursor - 60_000, nowMs, 21, job.timeZone ?? "UTC");
      if (expected === null) continue;
      for (const decision of decideRuns(expected, evidence, job.path!, job.graceMinutes * 60_000, nowMs).slice(0, 20)) {
        if (decision.kind === "missed") await sweepQuietJobs(nowMs, [job.id]);
        else await recordPing(job.token, decision.kind, decision.kind === "fail" ? `HTTP ${decision.status}` : null, decision.atMs!);
        const next = nextOfSchedules(job.schedule!, decision.dueMs, job.timeZone ?? "UTC");
        await db.update(schema.checkinJobs).set({ nextDueAt: next === null ? null : new Date(next), updatedAt: new Date(nowMs) }).where(eq(schema.checkinJobs.id, job.id));
        checked++;
      }
      await db.update(schema.checkinJobs).set({ lastEvidenceCheckedAt: new Date(nowMs), evidenceState: "ok" }).where(eq(schema.checkinJobs.id, job.id));
    }
  }
  return { checked, unavailable };
}
