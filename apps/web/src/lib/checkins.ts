/**
 * Check-ins: "did the daily thing happen?" A job hits its link when it runs. When the next
 * check-in is late by more than the grace, the job is quiet and the owner hears, once, on
 * every channel they set up; when it checks in again they hear it recovered. A job can also
 * report a failure outright (/fail) and is then down at once.
 */
import { ApiError } from "@/lib/api-error";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { track } from "@/lib/analytics/server";
import { appendAudit } from "@/lib/audit";
import { randomToken } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import { matchesProject, type DeliveryResult } from "./alerts/channels";
import { deliverToPerson, markSuppressed, type PersonClass } from "./alerts/person";
import { alertMuted } from "./mutes";
import { pageGithub, pagerEnabled } from "./pager";
import { nextRun } from "./vercel-schedules";
import { nextOfSchedules, scheduleCount, scheduleList, tightestSchedule } from "./schedule-list";
import { retireUrl } from "./alerts/job-links";
import { insertJobAlert } from "./alerts/job-alert";
import type { Probe } from "./probes";
import type { AlertMode } from "./checkin-alert-mode";
import { markIncident, startFallback, type Fallback } from "./fallback";
import { countBucketAt, summarizeCounts, type FailRateWindow, failRateReason, failRateState, failRateTransition, FAIL_RATE_PRUNE_MS, FAIL_RATE_WINDOW_MS, type CountSummary } from "./checkin-fail-rate";

export { jobIssue, type JobIssue } from "./checkin-issue";

export type StoredJobStatus = "new" | "up" | "late" | "down" | "paused" | "retired";
export type JobStatus = StoredJobStatus | "never_checked_in";
export type PingKind = "ok" | "start" | "fail";

export const MIN_PERIOD_MINUTES = 1;
export const MAX_PERIOD_MINUTES = 60 * 24 * 31;
export const NEVER_CHECKED_IN_MS = 24 * 60 * 60_000;
export const MAX_PAUSE_DAYS = 90;

/** True while a timed pause is still running. The clock ends it; nothing writes it back. */
export function pausedNow(pausedUntil: Date | null | undefined, nowMs = Date.now()): boolean {
  return pausedUntil != null && pausedUntil.getTime() > nowMs;
}

const ISO_WITH_ZONE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The one check for a pause end time, used by PATCH, MCP update_job and the ping link's /pause.
 * An ISO time with a zone, in the future, at most 90 days away. Null clears it.
 */
export function cleanPausedUntil(raw: unknown, nowMs = Date.now()): { ok: true; value: Date | null } | { ok: false; message: string } {
  if (raw === null) return { ok: true, value: null };
  const m = typeof raw === "string" ? ISO_WITH_ZONE.exec(raw.trim()) : null;
  // Date.parse rolls Feb 31 into March and 24:00 into tomorrow: a time that does not exist is refused.
  const real = m !== null && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDate() === +m[3] && +m[4] <= 23;
  const ms = real ? Date.parse(m[0]) : NaN;
  if (!Number.isFinite(ms) || ms <= nowMs || ms > nowMs + MAX_PAUSE_DAYS * 86_400_000) {
    return { ok: false, message: `pausedUntil: an ISO time with a zone, like 2026-12-10T09:00:00Z, in the future and at most ${MAX_PAUSE_DAYS} days away, or null to clear` };
  }
  return { ok: true, value: new Date(ms) };
}

export type JobView = {
  id: string;
  name: string;
  factory: string | null;
  metricName: string | null;
  project: string | null;
  owner: string | null;
  alertMode: AlertMode;
  maxRunMinutes: number | null;
  /** One GitHub Actions workflow Spooky starts when a window is missed past grace. Null: none. */
  fallback: Fallback | null;
  minCount: number | null;
  failRateThreshold: number;
  failRateMinAttempts: number;
  /** "24h" judges the rolling 24h sum; "ping" judges the latest counted ping alone. */
  failRateWindow: FailRateWindow;
  failRateBreached: boolean;
  okCount24h: number | null;
  failedCount24h: number | null;
  failRate24h: number | null;
  mode: "total" | "count";
  cap: number | null;
  resetText: string | null;
  dailyThreshold: number | null;
  milestone: number | null;
  source: "manual" | "vercel";
  externalRef: string | null;
  path: string | null;
  schedule: string | null;
  /** The same schedules as a list: one entry for most jobs, several for a Vercel path on more than one schedule. */
  schedules: { cron: string; timeZone: string }[];
  timeZone: string | null;
  probe: Probe | null;
  evidenceState: "ok" | "not_readable" | "unavailable" | null;
  watched: boolean;
  watchNote: string | null;
  /** Set when a page check runs more often than every 30 min: each check may wake a sleeping database. */
  probeNote: string | null;
  periodMinutes: number;
  graceMinutes: number;
  status: JobStatus;
  lastPingAt: string | null;
  lastPingKind: string | null;
  lastNote: string | null;
  nextDueAt: string | null;
  /** Quiet until this time, then watched again by itself. Null when not paused on a timer. */
  pausedUntil: string | null;
  missCount: number;
  createdAt: string;
  /** The link the job hits. Only the owner sees it, and only through the API or their own page. Null for a probe job: Spooky runs that check itself. */
  pingUrl: string | null;
};

export function pingUrlFor(token: string): string {
  return new URL(`/api/ping/${token}`, appUrl()).toString();
}

/** How long a new job may stay silent before it is flagged: a day, or its first period plus grace if longer. */
export function firstCheckInWindowMs(job: { periodMinutes?: number; graceMinutes?: number; schedule?: string | null; timeZone?: string | null; source?: string; createdAt?: Date }): number {
  if (job.source === "manual" && job.schedule && job.createdAt) {
    const due = nextOfSchedules(job.schedule, job.createdAt.getTime(), job.timeZone ?? "UTC");
    if (due !== null) return due - job.createdAt.getTime() + (job.graceMinutes ?? 0) * 60_000;
  }
  return Math.max(NEVER_CHECKED_IN_MS, ((job.periodMinutes ?? 0) + (job.graceMinutes ?? 0)) * 60_000);
}

export function jobDisplayStatus(job: { status: StoredJobStatus; lastPingAt: Date | null; createdAt: Date; periodMinutes?: number; graceMinutes?: number; schedule?: string | null; timeZone?: string | null; source?: string; pausedUntil?: Date | null }, nowMs = Date.now()): JobStatus {
  if (job.status === "retired") return "retired";
  if (pausedNow(job.pausedUntil, nowMs)) return "paused";
  return job.status === "new" && !job.lastPingAt && nowMs - job.createdAt.getTime() >= firstCheckInWindowMs(job) ? "never_checked_in" : job.status;
}

export function checkinStatus(job: Parameters<typeof jobDisplayStatus>[0] & { evidenceState: "ok" | "not_readable" | "unavailable" | null }, nowMs = Date.now()): JobStatus {
  if (job.status !== "retired" && job.source === "vercel" && job.evidenceState !== "ok") return "paused";
  return jobDisplayStatus(job, nowMs);
}

/** Statuses an agent can filter on. "issues" means anything that needs a look: late, down or never checked in. */
export const JOB_STATUSES: readonly JobStatus[] = ["new", "never_checked_in", "up", "late", "down", "paused", "retired"];
export function parseStatusFilter(raw: string | null): Set<JobStatus> | null {
  if (!raw) return null;
  const out = new Set<JobStatus>();
  for (const part of raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (part === "issues") ["late", "down", "never_checked_in"].forEach((s) => out.add(s as JobStatus));
    else if ((JOB_STATUSES as readonly string[]).includes(part)) out.add(part as JobStatus);
    else return null;
  }
  return out.size ? out : null;
}

/** What the job's own check-in link may read back: its state, never other jobs or the account. */
export type JobStatusByLink = { name: string; owner: string | null; status: JobStatus; lastCheckIn: string | null; lastResult: string | null; lastNote: string | null; nextDue: string | null; pausedUntil: string | null; failRateBreached: boolean; okCount24h: number | null; failedCount24h: number | null; failRate24h: number | null };

export async function jobStatusByToken(token: string, nowMs = Date.now()): Promise<JobStatusByLink | null> {
  if (!token || token.length > 200) return null;
  const [j] = await getDb().select().from(schema.checkinJobs).where(eq(schema.checkinJobs.token, token)).limit(1);
  if (!j) return null;
  const counts = (await loadCountSummaries([j.id], nowMs)).get(j.id) ?? null;
  const v = view(j, nowMs, counts);
  return { name: v.name, owner: v.owner, status: v.status, lastCheckIn: v.lastPingAt, lastResult: v.lastPingKind, lastNote: v.lastNote, nextDue: v.nextDueAt, pausedUntil: v.pausedUntil, failRateBreached: v.failRateBreached, okCount24h: v.okCount24h, failedCount24h: v.failedCount24h, failRate24h: v.failRate24h };
}

export function sortJobViews<T extends { name: string; status: JobStatus }>(jobs: T[]): T[] {
  return [...jobs].sort((a, b) => Number(a.status === "retired") - Number(b.status === "retired") || a.name.localeCompare(b.name));
}

/**
 * Pure: a page check that runs more often than every 30 minutes gets a plain warning. If the page
 * reads a database that sleeps when idle (Neon, Supabase), every check wakes it and can use up a
 * free plan's monthly compute.
 */
export function probeNote(probe: Probe | null, periodMinutes: number): string | null {
  if (!probe || periodMinutes >= 30) return null;
  const perDay = Math.round(1440 / Math.max(1, periodMinutes));
  const loadOnly = "page" in probe && !probe.page.links?.length && !probe.page.answer?.length;
  return `${loadOnly ? "Page loads. " : ""}This page is checked about ${perDay} times a day. If it reads a database that sleeps when idle (Neon, Supabase), each check wakes it and can use up a free plan. Check it no more often than the jobs it watches, or have each job check in instead.`;
}

function view(j: typeof schema.checkinJobs.$inferSelect, nowMs = Date.now(), counts: CountSummary | null = null): JobView {
  const status = checkinStatus(j, nowMs);
  return {
    id: j.id,
    name: j.name,
    factory: j.factory,
    metricName: j.metricName,
    project: j.project,
    owner: j.owner,
    alertMode: j.alertMode ?? "normal",
    maxRunMinutes: j.maxRunMinutes,
    fallback: j.fallback ? { repo: j.fallback.repo, workflow: j.fallback.workflow, ref: j.fallback.ref, ...(j.fallback.inputs ? { inputs: j.fallback.inputs } : {}), ...(j.fallback.maxPerDay !== undefined ? { maxPerDay: j.fallback.maxPerDay } : {}) } : null,
    minCount: j.minCount,
    failRateThreshold: j.failRateThreshold,
    failRateMinAttempts: j.failRateMinAttempts,
    failRateWindow: j.failRateWindow === "ping" ? "ping" : "24h",
    failRateBreached: j.failRateBreached,
    okCount24h: counts?.ok ?? null,
    failedCount24h: counts?.failed ?? null,
    failRate24h: counts?.rate ?? null,
    mode: j.valueMode,
    cap: j.valueCap,
    resetText: j.valueReset,
    dailyThreshold: j.dailyThreshold,
    milestone: j.milestone,
    source: j.source,
    externalRef: j.externalRef,
    path: j.path,
    schedule: j.schedule,
    schedules: scheduleList(j.schedule, j.timeZone),
    timeZone: j.timeZone,
    probe: j.probe,
    evidenceState: j.evidenceState,
    watched: j.status !== "retired" && (j.source === "manual" || (j.status !== "paused" && j.evidenceState === "ok")),
    watchNote: j.status === "retired" ? null : j.source === "vercel" && j.evidenceState === "not_readable" ? "Found on Vercel, not watched yet. Vercel's integration cannot read request history. To watch it, add a read token for this team in Settings, or add one check-in line." : j.source === "vercel" && j.evidenceState === "unavailable" ? "Vercel request history is unavailable right now." : null,
    probeNote: probeNote(j.probe, j.periodMinutes),
    periodMinutes: j.periodMinutes,
    graceMinutes: j.graceMinutes,
    status,
    lastPingAt: j.lastPingAt?.toISOString() ?? null,
    lastPingKind: j.lastPingKind,
    lastNote: j.failRateBreached ? j.failRateReason : j.lastNote,
    nextDueAt: j.nextDueAt?.toISOString() ?? null,
    pausedUntil: j.pausedUntil?.toISOString() ?? null,
    missCount: j.missCount,
    createdAt: j.createdAt.toISOString(),
    pingUrl: j.probe ? null : pingUrlFor(j.token),
  };
}

export function cleanName(raw: unknown): string | null {
  const v = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  return v.length >= 2 && v.length <= 80 ? v : null;
}

export function cleanFactory(raw: unknown): string | null {
  return cleanShortString(raw, 60, true);
}

export const cleanMetricName = cleanFactory;

export function cleanModel(raw: unknown): string | null {
  return cleanShortString(raw, 100);
}

export function cleanShortString(raw: unknown, limit: number, trim = false): string | null {
  if (typeof raw !== "string") return null;
  const value = trim ? raw.trim() : raw;
  return value.length > 0 && value.length <= limit && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value) ? value : null;
}

export function cleanTokens(raw: unknown): number | null {
  return cleanCount(raw, 2_147_483_647);
}

export function cleanMinutes(raw: unknown, fallback: number | null, max = MAX_PERIOD_MINUTES): number | null {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n >= MIN_PERIOD_MINUTES && n <= max ? n : null;
}

export function cleanOwner(raw: unknown): string | null {
  return typeof raw === "string" ? raw.trim().replace(/\s+/g, " ").slice(0, 81) || null : null;
}

export function cleanCount(raw: unknown, max = 1_000_000_000): number | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const value = String(raw);
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n <= max ? n : null;
}

export function cleanValue(raw: unknown): number | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  if (typeof raw === "string" && !raw.trim()) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function cleanRuleNumber(raw: unknown): number | null {
  const value = cleanValue(raw);
  return value !== null && value > 0 ? value : null;
}

export function valueAlertPlan(job: Pick<typeof schema.checkinJobs.$inferSelect, "id" | "name" | "valueMode" | "valueCap" | "valueReset" | "dailyThreshold" | "milestone">, before: number, current: number, day: string, crossingKey: string, dailyBefore: number) {
  const alerts: { subject: string; text: string; priority: "high" | "default"; key: string }[] = [];
  const reset = job.valueReset ? ` ${job.valueReset}.` : "";
  if (job.valueCap != null) {
    for (const [fraction, label, priority] of [[0.8, "80% warning", "default"], [1, "100% limit", "high"]] as const) {
      if (before < job.valueCap * fraction && current >= job.valueCap * fraction) alerts.push({ subject: `${job.name}: ${label}`, text: `${job.name} reached ${current} of its ${job.valueCap} cap.${reset}`, priority, key: `job_value:cap:${label}:${crossingKey}` });
    }
  }
  if (job.dailyThreshold != null && dailyBefore < job.dailyThreshold && current >= job.dailyThreshold) {
    alerts.push({ subject: `${job.name}: daily threshold`, text: `${job.name} reached ${current} on ${day} UTC, passing its daily threshold of ${job.dailyThreshold}.`, priority: "default", key: `job_value:daily:${job.id}:${day}` });
  }
  if (job.milestone != null && current > before) {
    const first = Math.max(1, Math.floor(before / job.milestone) + 1);
    const last = Math.floor(current / job.milestone);
    for (let n = first; n <= last; n++) {
      const target = n * job.milestone;
      alerts.push({ subject: `${job.name}: ${target} milestone`, text: `${job.name} reached ${current}, crossing ${target}.`, priority: "default", key: `job_value:milestone:${job.id}:${job.valueMode === "count" ? `${day}:` : ""}${n}` });
    }
  }
  return alerts;
}

export function classifyPing(kind: PingKind, count: number | null, minCount: number | null, note: string | null): { kind: PingKind; note: string | null } {
  if (kind !== "ok" || count === null || minCount === null || count >= minCount) return { kind, note };
  const reason = `ran but did nothing: count ${count}, expected at least ${minCount}`;
  return { kind: "fail", note: `${note ? `${note.slice(0, 199 - reason.length)} ` : ""}${reason}` };
}

export function isHungRun(lastPingKind: string | null, maxRunMinutes: number | null): boolean {
  return lastPingKind === "start" && maxRunMinutes !== null;
}

export function pingDueAt(kind: PingKind, periodMinutes: number, maxRunMinutes: number | null, nowMs: number, schedule?: string | null, timeZone = "UTC", source = "manual"): number {
  // A run that reports a little early still counts for the occurrence it belongs to.
  const early = Math.min(5, Math.floor(periodMinutes / 2)) * 60_000;
  // A Vercel path on several schedules is due at the earliest next run of any of them. One schedule keeps the period rule.
  if (source === "vercel" && schedule && scheduleCount(schedule) > 1) return nextOfSchedules(schedule, nowMs + early, timeZone) ?? nowMs + periodMinutes * 60_000;
  if (source === "manual" && schedule && !(kind === "start" && maxRunMinutes !== null)) return nextOfSchedules(schedule, nowMs + early, timeZone) ?? nowMs + periodMinutes * 60_000;
  return nowMs + (kind === "start" && maxRunMinutes !== null ? maxRunMinutes : periodMinutes) * 60_000;
}

export function schedulePeriodMinutes(schedule: string, timeZone: string, fromMs: number): number {
  // A path on several schedules: the tightest one sets the period.
  if (scheduleCount(schedule) > 1) return tightestSchedule(schedule, timeZone, fromMs).periodMinutes;
  const first = nextRun(schedule, fromMs, timeZone);
  const second = first === null ? null : nextRun(schedule, first, timeZone);
  return first !== null && second !== null ? Math.max(1, Math.round((second - first) / 60_000)) : 1440;
}

export function dueState(dueMs: number, graceMinutes: number, nowMs: number): "on_time" | "late" | "quiet" {
  return nowMs <= dueMs ? "on_time" : nowMs < dueMs + graceMinutes * 60_000 ? "late" : "quiet";
}

async function loadCountSummaries(jobIds: string[], nowMs: number, db = getDb()): Promise<Map<string, CountSummary>> {
  if (!jobIds.length) return new Map();
  const query = db
    .select({
      jobId: schema.checkinCountBuckets.jobId,
      ok: sql<number>`coalesce(sum(${schema.checkinCountBuckets.okTotal}), 0)`,
      failed: sql<number>`coalesce(sum(${schema.checkinCountBuckets.failedTotal}), 0)`,
    })
    .from(schema.checkinCountBuckets)
    .where(and(inArray(schema.checkinCountBuckets.jobId, jobIds), gte(schema.checkinCountBuckets.bucketAt, countBucketAt(nowMs - FAIL_RATE_WINDOW_MS)), lte(schema.checkinCountBuckets.bucketAt, new Date(nowMs))));
  const rows = await query.groupBy(schema.checkinCountBuckets.jobId);
  return new Map(rows.map((row) => {
    const ok = Number(row.ok);
    const failed = Number(row.failed);
    const rate = ok + failed === 0 ? 0 : Math.round(failed / (ok + failed) * 1_000) / 10;
    return [row.jobId, { ok, failed, rate }];
  }));
}

export async function listJobs(userId: string): Promise<JobView[]> {
  const rows = await getDb().select().from(schema.checkinJobs).where(eq(schema.checkinJobs.userId, userId)).orderBy(asc(schema.checkinJobs.name));
  const nowMs = Date.now();
  const counts = await loadCountSummaries(rows.map((row) => row.id), nowMs);
  return sortJobViews(rows.map((row) => view(row, nowMs, counts.get(row.id) ?? null)));
}

export async function getJob(userId: string, id: string): Promise<JobView | null> {
  const [j] = await getDb().select().from(schema.checkinJobs).where(and(eq(schema.checkinJobs.userId, userId), eq(schema.checkinJobs.id, id))).limit(1);
  if (!j) return null;
  return view(j, Date.now(), (await loadCountSummaries([j.id], Date.now())).get(j.id) ?? null);
}

export type CreateJobInput = { userId: string; name: string; factory: string | null; metricName: string | null; periodMinutes: number; graceMinutes: number; project: string | null; owner: string | null; alertMode: AlertMode; maxRunMinutes: number | null; minCount: number | null; failRateThreshold?: number; failRateMinAttempts?: number; failRateWindow?: FailRateWindow; mode: "total" | "count"; cap: number | null; resetText: string | null; dailyThreshold: number | null; milestone: number | null; schedule: string | null; timeZone: string | null; probe: Probe | null; fallback?: Fallback | null; actor: string; externalRef?: string; vercelConnectionId?: string; vercelProjectId?: string; path?: string; onInserted?: (inserted: boolean) => void };

type InitialJobState = Partial<Pick<typeof schema.checkinJobs.$inferInsert, "status" | "lastPingAt" | "lastPingKind" | "nextDueAt" | "missCount" | "updatedAt">>;

/** The one checkin_jobs column list. Claiming an unclaimed link uses this inside its transaction. */
export function insertJobRow(input: CreateJobInput, options: { db?: Pick<Db, "insert">; token?: string; createdAt?: Date; initial?: InitialJobState } = {}) {
  const db = options.db ?? getDb();
  const createdAt = options.createdAt ?? new Date();
  return db
    .insert(schema.checkinJobs)
    .values({ userId: input.userId, name: input.name, factory: input.factory, metricName: input.metricName, token: options.token ?? randomToken(18), externalRef: input.externalRef, vercelConnectionId: input.vercelConnectionId, vercelProjectId: input.vercelProjectId, path: input.path, periodMinutes: input.periodMinutes, graceMinutes: input.graceMinutes, project: input.project, owner: input.owner, alertMode: input.alertMode === "normal" ? null : input.alertMode, maxRunMinutes: input.maxRunMinutes, minCount: input.minCount, failRateThreshold: input.failRateThreshold ?? 10, failRateMinAttempts: input.failRateMinAttempts ?? 5, failRateWindow: input.failRateWindow === "ping" ? "ping" : null, valueMode: input.mode, valueCap: input.cap, valueReset: input.resetText, dailyThreshold: input.dailyThreshold, milestone: input.milestone, schedule: input.schedule, timeZone: input.timeZone, probe: input.probe, fallback: input.fallback ? { ...input.fallback, configuredBy: input.actor } : null, createdAt, nextDueAt: input.schedule ? new Date(nextOfSchedules(input.schedule, createdAt.getTime(), input.timeZone ?? "UTC") ?? createdAt.getTime() + input.periodMinutes * 60_000) : null, ...options.initial });
}

export async function createJob(input: CreateJobInput): Promise<JobView> {
  const token = randomToken(18);
  const createdAt = new Date();
  const insert = insertJobRow(input, { token, createdAt });
  // A keyed create claims by insert: a second run with the same key, or with the same Vercel project and path
  // (the partial unique index checkin_jobs_user_vercel_cron_uq), returns the job the first one made.
  const identity = input.vercelProjectId && input.path ? { projectId: input.vercelProjectId, path: input.path } : null;
  const [j] = input.externalRef || identity ? await insert.onConflictDoNothing().returning() : await insert.returning();
  input.onInserted?.(Boolean(j));
  if (!j && (input.externalRef || identity)) {
    const byRef = input.externalRef ? eq(schema.checkinJobs.externalRef, input.externalRef) : undefined;
    const byIdentity = identity ? and(eq(schema.checkinJobs.vercelProjectId, identity.projectId), eq(schema.checkinJobs.path, identity.path), ne(schema.checkinJobs.status, "retired")) : undefined;
    const [existing] = await getDb().select().from(schema.checkinJobs).where(and(eq(schema.checkinJobs.userId, input.userId), or(byRef, byIdentity))).limit(1);
    if (existing) {
      let current = existing;
      if (input.vercelConnectionId && existing.vercelConnectionId !== input.vercelConnectionId) {
        const [assigned] = await getDb().update(schema.checkinJobs).set({ vercelConnectionId: input.vercelConnectionId }).where(and(eq(schema.checkinJobs.id, existing.id), eq(schema.checkinJobs.userId, input.userId))).returning();
        if (assigned) {
          await appendAudit({ actor: input.actor, userId: input.userId, action: "checkin.updated", target: `checkin:${existing.id}`, before: { vercelConnectionId: existing.vercelConnectionId }, after: { vercelConnectionId: input.vercelConnectionId } });
          current = assigned;
        }
      }
      return view(current);
    }
  }
  if (!j) throw new Error("check-in creation failed");
  await appendAudit({ actor: input.actor, userId: input.userId, action: "checkin.created", target: `checkin:${j.id}`, after: { name: j.name, alertMode: input.alertMode, periodMinutes: j.periodMinutes, graceMinutes: j.graceMinutes, schedule: j.schedule, timeZone: j.timeZone, probe: j.probe } });
  return view(j);
}

const cleanCron = (schedule: string | null | undefined) => (schedule ?? "").trim().replace(/\s+/g, " ");
function canonicalZone(zone: string | null | undefined): string {
  try { return new Intl.DateTimeFormat("en-US", { timeZone: zone ?? "UTC" }).resolvedOptions().timeZone; } catch { return zone ?? "UTC"; }
}

/** Postgres unique violation, bare or wrapped by the ORM. */
function isUniqueViolation(err: unknown): boolean {
  const code = (e: unknown) => (e && typeof e === "object" ? (e as { code?: unknown }).code : undefined);
  return code(err) === "23505" || code((err as { cause?: unknown } | null)?.cause) === "23505";
}

export async function updateJob(userId: string, id: string, patch: { name?: string; factory?: string | null; metricName?: string | null; periodMinutes?: number; graceMinutes?: number; project?: string | null; owner?: string | null; alertMode?: AlertMode; maxRunMinutes?: number | null; minCount?: number | null; failRateThreshold?: number; failRateMinAttempts?: number; failRateWindow?: FailRateWindow; mode?: "total" | "count"; cap?: number | null; resetText?: string | null; dailyThreshold?: number | null; milestone?: number | null; schedule?: string | null; timeZone?: string | null; probe?: Probe | null; fallback?: Fallback | null; paused?: boolean; pausedUntil?: Date | null; retired?: boolean }, actor: string): Promise<JobView | null> {
  const db = getDb();
  const [cur] = await db.select().from(schema.checkinJobs).where(and(eq(schema.checkinJobs.userId, userId), eq(schema.checkinJobs.id, id))).limit(1);
  if (!cur) return null;
  const set: Partial<typeof schema.checkinJobs.$inferInsert> = { updatedAt: new Date() };
  if (patch.name) set.name = patch.name;
  if (patch.factory !== undefined) set.factory = patch.factory;
  if (patch.metricName !== undefined) set.metricName = patch.metricName;
  if (patch.periodMinutes) set.periodMinutes = patch.periodMinutes;
  if (patch.graceMinutes !== undefined) set.graceMinutes = patch.graceMinutes;
  if (patch.project !== undefined) set.project = patch.project;
  if (patch.owner !== undefined) set.owner = patch.owner;
  if (patch.alertMode !== undefined) set.alertMode = patch.alertMode === "normal" ? null : patch.alertMode;
  if (patch.maxRunMinutes !== undefined) set.maxRunMinutes = patch.maxRunMinutes;
  if (patch.minCount !== undefined) set.minCount = patch.minCount;
  if (patch.failRateThreshold !== undefined) set.failRateThreshold = patch.failRateThreshold;
  if (patch.failRateMinAttempts !== undefined) set.failRateMinAttempts = patch.failRateMinAttempts;
  if (patch.failRateWindow !== undefined) set.failRateWindow = patch.failRateWindow === "ping" ? "ping" : null;
  if (patch.mode !== undefined) set.valueMode = patch.mode;
  if (patch.cap !== undefined) set.valueCap = patch.cap;
  if (patch.resetText !== undefined) set.valueReset = patch.resetText;
  if (patch.dailyThreshold !== undefined) set.dailyThreshold = patch.dailyThreshold;
  if (patch.milestone !== undefined) set.milestone = patch.milestone;
  if (patch.schedule !== undefined) set.schedule = patch.schedule;
  if (patch.timeZone !== undefined) set.timeZone = patch.timeZone;
  if (patch.probe !== undefined) set.probe = patch.probe;
  // An omitted maxPerDay keeps the saved one: the cap is the owner's choice, so a new repo, workflow, ref or inputs never resets it. Sending 3 resets it; null clears all.
  if (patch.fallback !== undefined) set.fallback = patch.fallback ? { ...patch.fallback, ...(patch.fallback.maxPerDay === undefined && cur.fallback?.maxPerDay !== undefined ? { maxPerDay: cur.fallback.maxPerDay } : {}), configuredBy: actor } : null;
  if (patch.paused === true) set.status = "paused";
  // A timed pause never touches status: readers compare it with the clock.
  if (patch.pausedUntil !== undefined) set.pausedUntil = patch.pausedUntil;
  if (patch.paused === false && patch.pausedUntil === undefined) set.pausedUntil = null;
  if (patch.paused === false && cur.status === "paused") set.status = cur.lastPingAt ? "up" : "new";
  if (patch.retired === true) set.status = "retired";
  if (patch.retired === false && cur.status === "retired") set.status = cur.lastPingKind === "fail" ? "down" : cur.lastPingAt ? "up" : "new";
  // Coming back from paused or retired starts the clock now: the time spent away is not a miss.
  if ((patch.paused === false && cur.status === "paused") || (patch.retired === false && cur.status === "retired")) {
    const schedule = patch.schedule === undefined ? cur.schedule : patch.schedule;
    const zone = patch.timeZone === undefined ? cur.timeZone : patch.timeZone;
    set.missCount = 0;
    set.nextDueAt = cur.lastPingAt ? new Date(pingDueAt("ok", patch.periodMinutes ?? cur.periodMinutes, null, Date.now(), schedule, zone ?? "UTC", cur.source)) : null;
  }
  // A new period moves the next due time from the last check-in.
  if (patch.schedule !== undefined || patch.timeZone !== undefined || patch.periodMinutes !== undefined || patch.maxRunMinutes !== undefined) {
    const schedule = patch.schedule === undefined ? cur.schedule : patch.schedule;
    const zone = patch.timeZone === undefined ? cur.timeZone : patch.timeZone;
    const fromMs = cur.lastPingAt?.getTime() ?? cur.createdAt.getTime();
    // Only a new schedule or time zone can leave occurrences that never existed behind: those are never owed, so start from the later of the last check-in and now.
    // A period-only or max-run-only edit keeps the schedule, so a due, unreported occurrence stays due.
    // Repeating the stored value is not a change.
    const scheduleChanged = (patch.schedule !== undefined && cleanCron(patch.schedule) !== cleanCron(cur.schedule)) || (patch.timeZone !== undefined && canonicalZone(patch.timeZone) !== canonicalZone(cur.timeZone));
    // Probes never catch up a slot from before this moment (dueProbeOccurrence).
    if (scheduleChanged) set.scheduleChangedAt = new Date();
    set.nextDueAt = cur.source === "manual" && schedule ? new Date(nextOfSchedules(schedule, scheduleChanged ? Math.max(fromMs, Date.now()) : fromMs, zone ?? "UTC") ?? Math.max(fromMs, Date.now()) + (patch.periodMinutes ?? cur.periodMinutes) * 60_000) : cur.lastPingAt ? new Date(pingDueAt(cur.lastPingKind as PingKind, patch.periodMinutes ?? cur.periodMinutes, patch.maxRunMinutes === undefined ? cur.maxRunMinutes : patch.maxRunMinutes, fromMs)) : null;
    if (cur.source === "manual" && schedule && patch.periodMinutes === undefined && (patch.schedule !== undefined || patch.timeZone !== undefined)) set.periodMinutes = schedulePeriodMinutes(schedule, zone ?? "UTC", Date.now());
  }
  let j: typeof schema.checkinJobs.$inferSelect;
  try {
    [j] = await db.update(schema.checkinJobs).set(set).where(and(eq(schema.checkinJobs.userId, userId), eq(schema.checkinJobs.id, id))).returning();
  } catch (err) {
    // checkin_jobs_user_vercel_cron_uq: bringing a retired job back onto a cron another live job already watches.
    if (isUniqueViolation(err)) throw new ApiError(409, "cron_already_watched", "Another job already watches this cron. Retire that one first.");
    throw err;
  }
  await appendAudit({ actor, userId, action: "checkin.updated", target: `checkin:${id}`, before: { status: cur.status, alertMode: cur.alertMode ?? "normal", pausedUntil: cur.pausedUntil }, after: { ...patch } });
  return view(j, Date.now(), (await loadCountSummaries([j.id], Date.now(), db)).get(j.id) ?? null);
}

/** The job pauses itself through its own link: sets paused_until only. No ping, no status change. Null for an unknown token. */
export async function pauseJobByToken(token: string, until: Date): Promise<JobView | "probe" | null> {
  if (!token || token.length > 200) return null;
  const [j] = await getDb().update(schema.checkinJobs).set({ pausedUntil: until, updatedAt: new Date() }).where(and(eq(schema.checkinJobs.token, token), isNull(schema.checkinJobs.probe))).returning();
  if (!j) {
    // Only on a miss: a probe job's link takes no check-ins, so say why instead of "unknown".
    const [probe] = await getDb().select({ id: schema.checkinJobs.id }).from(schema.checkinJobs).where(and(eq(schema.checkinJobs.token, token), isNotNull(schema.checkinJobs.probe))).limit(1);
    return probe ? "probe" : null;
  }
  await appendAudit({ actor: "ping", userId: j.userId, action: "checkin.paused_until", target: `checkin:${j.id}`, after: { pausedUntil: until.toISOString() } });
  return view(j);
}

export async function deleteJob(userId: string, id: string, actor: string): Promise<boolean> {
  const r = await getDb().delete(schema.checkinJobs).where(and(eq(schema.checkinJobs.userId, userId), eq(schema.checkinJobs.id, id))).returning({ name: schema.checkinJobs.name });
  if (r.length) await appendAudit({ actor, userId, action: "checkin.deleted", target: `checkin:${id}`, before: { name: r[0].name } });
  return r.length > 0;
}

export async function recentPings(userId: string, id: string, limit = 20) {
  const job = await getJob(userId, id);
  if (!job) return null;
  const rows = await getDb().select().from(schema.checkinPings).where(eq(schema.checkinPings.jobId, id)).orderBy(desc(schema.checkinPings.at)).limit(limit);
  return rows.map((p) => ({ kind: p.kind, note: p.note, count: p.count, value: p.value, at: p.at.toISOString() }));
}

// ---------- The ping ----------

export type PingResult = { ok: true; job: JobView; recovered: boolean } | { ok: false; reason: "unknown" | "paused" | "probe" };

/**
 * A check-in. `ok` and `start` mean the job is alive; `fail` means it ran and failed.
 * Recovery is when a down or late job checks in ok. The note is kept short and plain.
 */
export type PingMetadata = {
  model?: string | null;
  env?: "dev" | "prod" | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  runId?: string | null;
  startedAt?: Date | null;
  finishedAt?: Date | null;
  estimatedUsd?: number | null;
  traceId?: string | null;
};

export type PingLabels = { factory: string | null; metricName: string | null };
export type PingCounts = { ok: number | null; failed: number | null };

export async function recordPing(token: string, kind: PingKind, note: string | null, nowMs = Date.now(), count: number | null = null, value: number | null = null, metadata: PingMetadata = {}, labels: PingLabels = { factory: null, metricName: null }, counts: PingCounts = { ok: null, failed: null }): Promise<PingResult> {
  const db = getDb();
  const [cur] = await db.select().from(schema.checkinJobs).where(eq(schema.checkinJobs.token, token)).limit(1);
  if (!cur) return { ok: false, reason: "unknown" };
  // Spooky runs a probe job itself (recordPingById); its link records nothing, so holding it cannot keep a broken check green.
  if (cur.probe) return { ok: false, reason: "probe" };
  return recordPingForJob(cur, kind, note, nowMs, count, value, metadata, labels, counts);
}

export async function recordPingById(id: string, kind: PingKind, note: string | null, nowMs = Date.now()): Promise<PingResult> {
  const [cur] = await getDb().select().from(schema.checkinJobs).where(eq(schema.checkinJobs.id, id)).limit(1);
  if (!cur) return { ok: false, reason: "unknown" };
  return recordPingForJob(cur, kind, note, nowMs, null, null);
}

async function recordPingForJob(cur: typeof schema.checkinJobs.$inferSelect, kind: PingKind, note: string | null, nowMs: number, count: number | null, value: number | null, metadata: PingMetadata = {}, labels: PingLabels = { factory: null, metricName: null }, counts: PingCounts = { ok: null, failed: null }): Promise<PingResult> {
  const db = getDb();
  if (cur.status === "paused") return { ok: false, reason: "paused" };
  for (const [field, value] of [["factory", labels.factory], ["metricName", labels.metricName]] as const) {
    if (value === null || cur[field]) continue;
    const column = schema.checkinJobs[field];
    const before = cur[field];
    const [labeled] = await db.update(schema.checkinJobs).set({ [field]: value }).where(and(eq(schema.checkinJobs.id, cur.id), or(isNull(column), eq(column, "")))).returning({ id: schema.checkinJobs.id });
    if (labeled) await appendAudit({ actor: "ping", userId: cur.userId, action: "checkin.labeled", target: `checkin:${cur.id}`, before: { [field]: before }, after: { [field]: value } });
  }
  const now = new Date(nowMs);
  if (counts.ok !== null || counts.failed !== null) {
    await db.insert(schema.checkinCountBuckets).values({ jobId: cur.id, bucketAt: countBucketAt(nowMs), okTotal: counts.ok ?? 0, failedTotal: counts.failed ?? 0 }).onConflictDoUpdate({
      target: [schema.checkinCountBuckets.jobId, schema.checkinCountBuckets.bucketAt],
      set: {
        okTotal: sql`${schema.checkinCountBuckets.okTotal} + excluded.ok_total`,
        failedTotal: sql`${schema.checkinCountBuckets.failedTotal} + excluded.failed_total`,
      },
    });
  }
  const hasCounts = counts.ok !== null || counts.failed !== null;
  const pingCounts = hasCounts ? { ok: counts.ok ?? 0, failed: counts.failed ?? 0 } : null;
  // "ping" jobs judge only a ping that carries counts, on those counts alone. A ping without counts (say ?status=start)
  // (or one under the minimum attempts) is no evidence either way, so it carries the breach state forward unchanged. Other jobs judge the rolling 24h sum.
  const pingWindow = cur.failRateWindow === "ping";
  const countSummary = pingWindow
    ? pingCounts ? summarizeCounts(pingCounts.ok, pingCounts.failed) : null
    : hasCounts || cur.failRateBreached
      ? (await loadCountSummaries([cur.id], nowMs, db)).get(cur.id) ?? null
      : null;
  const rateState = countSummary ? failRateState(countSummary.ok, countSummary.failed, cur.failRateThreshold, cur.failRateMinAttempts) : null;
  // Too few counted attempts to judge is no evidence either: carry the state forward, so a small batch never clears a breach.
  const carryRate = pingWindow && (!pingCounts || (rateState?.attempts ?? 0) < cur.failRateMinAttempts);
  const rateBreached = carryRate ? cur.failRateBreached : rateState?.breached ?? false;
  const rateTransition = failRateTransition(cur.failRateBreached, rateBreached);
  const rateReason = carryRate ? cur.failRateReason : rateBreached && countSummary ? failRateReason(countSummary, cur.failRateThreshold, cur.failRateWindow) : null;
  const decision = classifyPing(kind, count, cur.minCount, note ? note.replace(/\s+/g, " ").trim() : null);
  kind = decision.kind;
  const cleanNote = decision.note?.slice(0, 200) ?? null;
  const [previous] = value !== null && (cur.valueCap != null || cur.milestone != null || cur.dailyThreshold != null)
    ? await db.select({ id: schema.checkinPings.id, value: schema.checkinPings.value, at: schema.checkinPings.at }).from(schema.checkinPings).where(and(eq(schema.checkinPings.jobId, cur.id), isNotNull(schema.checkinPings.value))).orderBy(desc(schema.checkinPings.at)).limit(1)
    : [];
  await db.insert(schema.checkinPings).values({ jobId: cur.id, kind, note: cleanNote, count, value, ...metadata, at: now });
  const wasDown = cur.status === "down" || cur.status === "late";
  const wasRetired = cur.status === "retired";
  const nextStatus: JobStatus = kind === "fail" || rateBreached ? "down" : "up";
  const jobUpdate = {
    status: nextStatus,
    lastPingAt: now,
    lastPingKind: kind,
    lastNote: cleanNote,
    failRateBreached: rateBreached,
    failRateBreachedAt: rateBreached ? cur.failRateBreachedAt ?? now : null,
    failRateReason: rateReason,
    ...(pingCounts ? { lastOk: pingCounts.ok, lastFailed: pingCounts.failed } : {}),
    nextDueAt: new Date(pingDueAt(kind, cur.periodMinutes, cur.maxRunMinutes, nowMs, cur.schedule, cur.timeZone ?? "UTC", cur.source)),
    missCount: kind === "fail" ? cur.missCount : 0,
    updatedAt: now,
  };
  const markingRateBreach = rateTransition === "breach";
  let [j] = await db
    .update(schema.checkinJobs)
    .set(jobUpdate)
    .where(markingRateBreach ? and(eq(schema.checkinJobs.id, cur.id), eq(schema.checkinJobs.failRateBreached, false)) : eq(schema.checkinJobs.id, cur.id))
    .returning();
  const claimedRateBreach = !markingRateBreach || Boolean(j);
  if (!j && markingRateBreach) {
    const { failRateBreached: _breached, failRateBreachedAt: _breachedAt, failRateReason: _reason, ...pingUpdate } = jobUpdate;
    [j] = await db.update(schema.checkinJobs).set(pingUpdate).where(eq(schema.checkinJobs.id, cur.id)).returning();
  }
  if (wasRetired) {
    await appendAudit({ actor: "system:checkins", userId: cur.userId, action: "checkin.revived", target: `checkin:${cur.id}`, before: { status: cur.status }, after: { status: nextStatus, kind } });
  }
  if (value !== null && (j.valueCap != null || j.dailyThreshold != null || j.milestone != null)) {
    const day = now.toISOString().slice(0, 10);
    let daySum = value;
    if (j.valueMode === "count") {
      const [daily] = await db.select({ sum: sql<number>`coalesce(sum(${schema.checkinPings.value}), 0)` }).from(schema.checkinPings)
        .where(and(eq(schema.checkinPings.jobId, j.id), gte(schema.checkinPings.at, new Date(`${day}T00:00:00.000Z`)), lt(schema.checkinPings.at, new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000))));
      daySum = Number(daily?.sum ?? value);
    }
    const current = j.valueMode === "count" ? daySum : value;
    const before = j.valueMode === "count" ? daySum - value : previous?.value ?? 0;
    const crossingKey = `${j.id}:${j.valueMode === "count" ? day : "total"}:${previous?.id ?? "first"}`;
    const dailyBefore = j.valueMode === "count" ? before : previous?.at.toISOString().startsWith(day) ? before : 0;
    for (const alert of valueAlertPlan(j, before, current, day, crossingKey, dailyBefore)) {
      await notifyJob(j, "job_value", alert);
    }
  }
  if (kind === "fail") {
    // One alert per failing stretch, not one per run: a 10-minute check that keeps failing sends one
    // "run failed", then one "still failing" a day, then "back". A different error is news and alerts.
    const firstEpisode = cur.status !== "down";
    // A quiet job that now reports a failure starts a new failing stretch.
    const newStretch = firstEpisode || cur.lastPingKind !== "fail";
    const startMs = newStretch ? nowMs : await failingSinceMs(cur.id, nowMs);
    const plan = failAlertPlan({ jobId: j.id, name: j.name, firstEpisode: newStretch, startMs, nowMs, note: cleanNote });
    await notifyJob(j, "job_failed", {
      subject: plan.subject,
      text: `${plan.lead}${cleanNote ? ` Note: ${cleanNote}` : ""}${j.project ? ` Project: ${j.project}.` : ""}${j.owner ? ` Owner: ${j.owner}.` : ""}`,
      priority: plan.priority,
      key: plan.key,
      firstEpisode,
    });
  } else if (rateTransition === "breach" && claimedRateBreach && rateReason) {
    await notifyJob(j, "job_failed", {
      subject: `${j.name}: fail rate too high`,
      text: `${j.name} ${rateReason}.${j.project ? ` Project: ${j.project}.` : ""}${j.owner ? ` Owner: ${j.owner}.` : ""}`,
      priority: "high",
      key: `job_fail_rate:${j.id}:${(cur.failRateBreachedAt ?? now).toISOString().slice(0, 16)}`,
      firstEpisode: cur.status !== "down",
    });
  } else if (wasDown && cur.status === "down" && rateTransition !== "breach" && !rateBreached) {
    // "Back" goes to the person only when they were told it broke. A break the agent heard alone
    // (or the GitHub fix job took) closes quietly: the row is kept so Today pairs it.
    // Told means any alert since the last good run: a collapsed repeat has no alert of its own.
    const lastOk = await lastOkPingMs(cur.id, nowMs);
    const since = cur.failRateBreached ? cur.failRateBreachedAt?.getTime() ?? 0 : lastOk ?? (cur.lastPingAt?.getTime() ?? 0);
    const told = await db
      .select({ id: schema.alerts.id })
      .from(schema.alerts)
      .where(and(eq(schema.alerts.userId, cur.userId), inArray(schema.alerts.kind, ["job_quiet", "job_failed"]), sql`${schema.alerts.payload}->>'jobId' = ${cur.id}`, isNotNull(schema.alerts.sentAt), gte(schema.alerts.createdAt, new Date(since - 1000))))
      .limit(1);
    const failedFor = cur.lastPingKind === "fail" ? await failingSinceMs(cur.id, nowMs) : null;
    await notifyJob(j, "job_recovered", {
      silent: told.length === 0,
      subject: `${j.name}: back`,
      text: cur.failRateBreached ? `${j.name}'s ${cur.failRateWindow === "ping" ? "fail rate on the last ping" : "24h fail rate"} is back within its ${j.failRateThreshold}% limit.${j.owner ? ` Owner: ${j.owner}.` : ""}` : failedFor !== null ? `${j.name} passed again at ${now.toUTCString()} after failing for ${ago(nowMs - failedFor)}.${j.owner ? ` Owner: ${j.owner}.` : ""}` : `${j.name} checked in again at ${now.toUTCString()} after ${cur.missCount} missed ${cur.missCount === 1 ? "check-in" : "check-ins"}.${j.owner ? ` Owner: ${j.owner}.` : ""}`,
      priority: "low",
      key: `job_recovered:${j.id}:${now.toISOString().slice(0, 16)}`,
    });
  }
  return { ok: true, job: view(j, nowMs, countSummary), recovered: wasDown && kind !== "fail" && !rateBreached };
}

/** The last good run before `beforeMs`, or null when none is kept (pings are pruned after 30 days). */
async function lastOkPingMs(jobId: string, beforeMs: number): Promise<number | null> {
  const [r] = await getDb().select({ at: schema.checkinPings.at }).from(schema.checkinPings).where(and(eq(schema.checkinPings.jobId, jobId), eq(schema.checkinPings.kind, "ok"), lt(schema.checkinPings.at, new Date(beforeMs)))).orderBy(desc(schema.checkinPings.at)).limit(1);
  return r ? r.at.getTime() : null;
}

/** When the current failing stretch began: the first failed run after the last good one. */
async function failingSinceMs(jobId: string, nowMs: number): Promise<number> {
  const lastOk = await lastOkPingMs(jobId, nowMs);
  const [r] = await getDb().select({ at: schema.checkinPings.at }).from(schema.checkinPings).where(and(eq(schema.checkinPings.jobId, jobId), eq(schema.checkinPings.kind, "fail"), gte(schema.checkinPings.at, new Date(lastOk ?? 0)))).orderBy(asc(schema.checkinPings.at)).limit(1);
  return r ? Math.min(r.at.getTime(), nowMs) : nowMs;
}

/** Notes that differ only in numbers (counts, times, ids) are the same error. */
export function noteSignature(note: string | null): string {
  const norm = (note ?? "").toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  let h = 0;
  for (let i = 0; i < norm.length; i++) h = (Math.imul(h, 31) + norm.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * Pure: which alert a failed run makes. The key is unique per user, so a repeat with the same key
 * sends nothing. One key per failing stretch, error and day: the first run alerts, the same error
 * alerts again once a day as "still failing", and a new error alerts once.
 */
export function failAlertPlan(a: { jobId: string; name: string; firstEpisode: boolean; startMs: number; nowMs: number; note: string | null }): { key: string; subject: string; lead: string; priority: "high" | "default" } {
  const day = a.firstEpisode ? 0 : Math.floor(Math.max(0, a.nowMs - a.startMs) / 86_400_000);
  const key = `job_failed:${a.jobId}:${new Date(a.startMs).toISOString().slice(0, 16)}:${noteSignature(a.note)}:${day}`;
  const at = new Date(a.nowMs).toUTCString();
  if (day >= 1) return { key, subject: `${a.name}: still failing after ${ago(a.nowMs - a.startMs)}`, lead: `${a.name} has failed every run since ${new Date(a.startMs).toUTCString()}; latest at ${at}.`, priority: "default" };
  if (!a.firstEpisode) return { key, subject: `${a.name}: run failed, new error`, lead: `${a.name} is still failing (since ${new Date(a.startMs).toUTCString()}) with a different error at ${at}.`, priority: "high" };
  return { key, subject: `${a.name}: run failed`, lead: `${a.name} reported a failed run at ${at}.`, priority: "high" };
}

// ---------- The sweep ----------

/**
 * Whether the nth missed period alerts. The first miss always does. After that, only when the time
 * since the first alert crosses 1 h, 4 h or 24 h, then each further day, so a 5-minute job that
 * stops sends 4 alerts on day one instead of 288.
 */
export function shouldRealert(missCount: number, periodMinutes: number): boolean {
  if (missCount <= 1) return true;
  const before = (missCount - 2) * periodMinutes;
  const now = (missCount - 1) * periodMinutes;
  for (const t of [60, 240]) if (before < t && now >= t) return true;
  return Math.floor(now / 1440) > Math.floor(before / 1440);
}

/** Re-evaluate count windows even when no ping arrives, since old hourly buckets age out. */
export async function reevaluateFailRates(nowMs = Date.now()): Promise<void> {
  const db = getDb();
  const now = new Date(nowMs);
  await db.delete(schema.checkinCountBuckets).where(lt(schema.checkinCountBuckets.bucketAt, new Date(nowMs - FAIL_RATE_PRUNE_MS)));
  const cutoff = countBucketAt(nowMs - FAIL_RATE_WINDOW_MS);
  const jobs = await db.select().from(schema.checkinJobs).where(and(
    inArray(schema.checkinJobs.status, ["up", "late", "down"]),
    // A "ping" job has no window to age out; it is judged only when a ping arrives.
    or(isNull(schema.checkinJobs.failRateWindow), ne(schema.checkinJobs.failRateWindow, "ping")),
    or(isNull(schema.checkinJobs.pausedUntil), lte(schema.checkinJobs.pausedUntil, now)),
    or(sql`${schema.checkinJobs.id} in (select ${schema.checkinCountBuckets.jobId} from ${schema.checkinCountBuckets} where ${schema.checkinCountBuckets.bucketAt} >= ${cutoff} group by ${schema.checkinCountBuckets.jobId})`, eq(schema.checkinJobs.failRateBreached, true)),
  ));
  const summaries = await loadCountSummaries(jobs.map((job) => job.id), nowMs, db);
  for (const job of jobs) {
    const summary = summaries.get(job.id) ?? null;
    const next = summary ? failRateState(summary.ok, summary.failed, job.failRateThreshold, job.failRateMinAttempts) : null;
    const breached = next?.breached ?? false;
    const reason = breached && summary ? failRateReason(summary, job.failRateThreshold) : null;
    const transition = failRateTransition(job.failRateBreached, breached);
    if (transition === null) {
      if (breached && reason !== job.failRateReason) {
        await db.update(schema.checkinJobs).set({ status: "down", failRateReason: reason, updatedAt: now }).where(eq(schema.checkinJobs.id, job.id));
      }
      continue;
    }
    if (transition === "breach" && reason) {
      const [changed] = await db.update(schema.checkinJobs).set({ status: "down", failRateBreached: true, failRateBreachedAt: now, failRateReason: reason, updatedAt: now }).where(and(eq(schema.checkinJobs.id, job.id), eq(schema.checkinJobs.failRateBreached, false))).returning();
      if (!changed) continue;
      await notifyJob(changed, "job_failed", {
        subject: `${changed.name}: fail rate too high`,
        text: `${changed.name} ${reason}.${changed.project ? ` Project: ${changed.project}.` : ""}${changed.owner ? ` Owner: ${changed.owner}.` : ""}`,
        priority: "high",
        key: `job_fail_rate:${changed.id}:${now.toISOString().slice(0, 16)}`,
        firstEpisode: job.status !== "down",
      });
      continue;
    }
    const due = job.nextDueAt?.getTime() ?? nowMs + 1;
    const dueNow = dueState(due, job.graceMinutes, nowMs);
    const status: StoredJobStatus = job.lastPingKind === "fail" || dueNow === "quiet" ? "down" : dueNow === "late" ? "late" : "up";
    const [changed] = await db.update(schema.checkinJobs).set({ status, failRateBreached: false, failRateBreachedAt: null, failRateReason: null, updatedAt: now }).where(and(eq(schema.checkinJobs.id, job.id), eq(schema.checkinJobs.failRateBreached, true))).returning();
    if (!changed) continue;
    if (status === "down") continue;
    const told = await db.select({ id: schema.alerts.id }).from(schema.alerts).where(and(
      eq(schema.alerts.userId, job.userId),
      eq(schema.alerts.kind, "job_failed"),
      sql`${schema.alerts.payload}->>'jobId' = ${job.id}`,
      isNotNull(schema.alerts.sentAt),
      gte(schema.alerts.createdAt, job.failRateBreachedAt ?? new Date(0)),
    )).limit(1);
    await notifyJob(changed, "job_recovered", {
      silent: told.length === 0,
      subject: `${changed.name}: back`,
      text: summary ? `${changed.name}'s 24h fail rate is ${summary.rate}%, back within its ${changed.failRateThreshold}% limit.${changed.owner ? ` Owner: ${changed.owner}.` : ""}` : `${changed.name} has no counted runs left in its 24h fail rate window.${changed.owner ? ` Owner: ${changed.owner}.` : ""}`,
      priority: "low",
      key: `job_recovered:${changed.id}:${now.toISOString().slice(0, 16)}`,
    });
  }
}

/**
 * Called by the watcher every few minutes. A job past its due time but inside the grace is
 * "late" (no alert). Past the grace it is "down": one alert, then repeats on the back-off in
 * shouldRealert until it recovers. Jobs that never checked in stay "new" and never alert.
 */
export async function sweepQuietJobs(nowMs = Date.now(), onlyJobIds?: string[], skipJobIds?: ReadonlySet<string>): Promise<{ late: number; down: number }> {
  if (!onlyJobIds) await reevaluateFailRates(nowMs);
  const db = getDb();
  const now = new Date(nowMs);
  const candidates = await db
    .select()
    .from(schema.checkinJobs)
    .where(and(inArray(schema.checkinJobs.status, ["up", "late", "down"]), lt(schema.checkinJobs.nextDueAt, now), or(isNull(schema.checkinJobs.pausedUntil), lte(schema.checkinJobs.pausedUntil, now)), ...(onlyJobIds ? [inArray(schema.checkinJobs.id, onlyJobIds)] : [or(eq(schema.checkinJobs.source, "manual"), and(eq(schema.checkinJobs.source, "vercel"), eq(schema.checkinJobs.evidenceState, "not_readable")))])));
  let late = 0;
  let down = 0;
  for (const j of candidates) {
    // Deferred by the probe pass: Spooky did not run it, so it is not judged until it has.
    if (skipJobIds?.has(j.id)) continue;
    let due = j.nextDueAt!.getTime();
    // Back from a timed pause: the clock starts at the resume time, not at the stale due time. Nothing is written for it.
    if (j.pausedUntil) {
      due = Math.max(due, pingDueAt("ok", j.periodMinutes, null, j.pausedUntil.getTime(), j.schedule, j.timeZone ?? "UTC", j.source));
      if (due > nowMs) continue;
    }
    const hung = isHungRun(j.lastPingKind, j.maxRunMinutes);
    if (dueState(due, hung ? 0 : j.graceMinutes, nowMs) === "late") {
      if (j.status === "up") {
        await db.update(schema.checkinJobs).set({ status: "late", updatedAt: now }).where(eq(schema.checkinJobs.id, j.id));
        late += 1;
      }
      continue;
    }
    // Past the grace. Alert once per missed period: the due time moves forward by one period each time.
    const missCount = j.missCount + 1;
    const unionDue = j.source === "vercel" && j.schedule && scheduleCount(j.schedule) > 1 ? nextOfSchedules(j.schedule, due, j.timeZone ?? "UTC") : null;
    const nextDue = new Date(unionDue ?? (j.source === "manual" && j.schedule ? (nextOfSchedules(j.schedule, due, j.timeZone ?? "UTC") ?? due + j.periodMinutes * 60_000) : due + j.periodMinutes * 60_000));
    await db.update(schema.checkinJobs).set({ status: "down", missCount, nextDueAt: nextDue, updatedAt: now }).where(eq(schema.checkinJobs.id, j.id));
    down += 1;
    // After the alert: start the named fallback workflow once for this window. It has its own timeout and can never stop or delay the alert.
    const runFallback = async () => {
      try {
        const line = await startFallback(j, due, nowMs);
        if (line) await markIncident(j.userId, j.id, due, line);
      } catch (err) { console.error("[checkins] fallback step failed", (err as Error).message.slice(0, 120)); }
    };
    // Repeats back off: a job that stays quiet alerts again at 1 h, 4 h and 24 h, then once a day.
    // alert.logged_only marks an alert that would have been sent, so a skipped miss writes no line in log_only mode either.
    if (!shouldRealert(missCount, j.periodMinutes)) { await runFallback(); continue; }
    const lastHeard = j.lastPingAt ? `last heard ${ago(nowMs - j.lastPingAt.getTime())} ago` : "never heard from";
    await notifyJob({ ...j, status: "down", missCount }, "job_quiet", {
      subject: hung ? `${j.name}: started, never finished` : missCount === 1 ? `${j.name}: quiet` : `${j.name}: still quiet (${missCount} missed)`,
      text: hung ? `${j.name} started at ${j.lastPingAt?.toUTCString() ?? "an unknown time"} and did not finish within ${j.maxRunMinutes} min.${j.project ? ` Project: ${j.project}.` : ""}${j.owner ? ` Owner: ${j.owner}.` : ""}` : `${j.name} was due ${ago(nowMs - due)} ago and has not checked in; ${lastHeard}. Expected every ${j.periodMinutes >= 60 && j.periodMinutes % 60 === 0 ? `${j.periodMinutes / 60} h` : `${j.periodMinutes} min`}, grace ${j.graceMinutes} min.${j.project ? ` Project: ${j.project}.` : ""}${j.owner ? ` Owner: ${j.owner}.` : ""}`,
      priority: missCount === 1 ? "high" : "default",
      key: `job_quiet:${j.id}:${missCount}:${new Date(due).toISOString().slice(0, 16)}`,
    });
    await runFallback();
  }
  return { late, down };
}

/**
 * Pure: why an alert went to a person with no fix started, in one line, so nobody has to ask.
 * Null when a fix job covers the project (it was started on the first alert of this episode).
 */
export function noFixReason(s: { project: string | null; fixer: boolean; held: boolean }): string | null {
  if (!s.project) return "No fix started: this job has no project, so Spooky can't tell which repo to fix. Ask your agent to set the job's project and turn on the fix job.";
  if (s.held) return `No new fix started: an agent is already working on ${s.project}.`;
  if (!s.fixer) return `No fix started: the fix job isn't on for ${s.project}. Ask your agent to turn it on.`;
  return null;
}

export function ago(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return "under a minute";
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 6) / 10;
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} d`;
}

// ---------- Notify ----------

export async function notifyJob(j: typeof schema.checkinJobs.$inferSelect, kind: "job_quiet" | "job_failed" | "job_recovered" | "job_value", n: { subject: string; text: string; priority: "high" | "default" | "low"; key: string; firstEpisode?: boolean; silent?: boolean }) {
  // Paused until a time: nothing is sent. A fail ping during the pause is recorded, not alerted.
  if (pausedNow(j.pausedUntil)) return;
  const db = getDb();
  try {
    // Stopped watching this project (or its jobs): no alert, no ping, no GitHub page. The run chart still shows the run.
    // One line per alert, as normal mode sends one: none when this user, job and key already have one.
    // Two sweeps racing in the same second may write two (audit noise, nobody is told): settled.
    const loggedOnly = async () => {
      const target = `checkin:${j.id}`;
      const seen = await db.select({ userId: schema.auditLog.userId, action: schema.auditLog.action, target: schema.auditLog.target, key: sql<string | null>`${schema.auditLog.after}->>'key'` }).from(schema.auditLog)
        .where(and(eq(schema.auditLog.userId, j.userId), eq(schema.auditLog.action, "alert.logged_only"), eq(schema.auditLog.target, target), sql`${schema.auditLog.after}->>'key' = ${n.key}`)).limit(1);
      if (seen.some((r) => r.userId === j.userId && r.action === "alert.logged_only" && r.target === target && r.key === n.key)) return;
      await appendAudit({ actor: "system:checkins", userId: j.userId, action: "alert.logged_only", target, after: { jobId: j.id, kind, key: n.key } });
    };
    if (await alertMuted(j.userId, j.project, kind)) {
      // Read the job row now, owner-scoped: a line only if it still exists and is log_only (never the mode read before the sweep).
      const [cur] = await db.select({ alertMode: schema.checkinJobs.alertMode }).from(schema.checkinJobs).where(and(eq(schema.checkinJobs.id, j.id), eq(schema.checkinJobs.userId, j.userId))).limit(1);
      if (cur?.alertMode === "log_only") await loggedOnly();
      return;
    }
    const link = new URL("/app/jobs", appUrl()).toString();
    const [person] = await db.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, j.userId)).limit(1);
    // One statement decides and claims the key: no row if the job is gone or log_only, and two sweeps racing produce one alert.
    const claim = await insertJobAlert(db, { userId: j.userId, jobId: j.id, kind, key: n.key, to: person?.email ?? "", subject: n.subject, payload: { job: j.name, jobId: j.id, project: j.project, missCount: j.missCount } });
    if (!claim.id) {
      if (claim.mode === "log_only") await loggedOnly();
      return;
    }
    const row = { id: claim.id };
    const hold = async (why: Record<string, unknown>, action: string) => {
      await db.update(schema.alerts).set({ payload: sql`${schema.alerts.payload} || ${JSON.stringify(why)}::jsonb` }).where(eq(schema.alerts.id, row.id));
      await appendAudit({ actor: "system:checkins", userId: j.userId, action, target: `alert:${row.id}`, after: { kind, job: j.name } });
    };
    if (n.silent) return hold({ silent: true }, "alert.not_sent_person_never_told");
    let text = n.text;
    // The first notice of an episode needs you; repeats are updates; a recovery is a recovery (#102).
    const firstOfEpisode = kind === "job_quiet" ? j.missCount === 1 : n.firstEpisode === true;
    const cls: PersonClass = kind === "job_recovered" ? "recovered" : kind === "job_value" || firstOfEpisode ? "needs_you" : "update";
    // Pager off is the kill switch: the old delivery path, untouched.
    if (pagerEnabled() && kind !== "job_recovered" && kind !== "job_value") {
      const channels = await db.select().from(schema.alertChannels).where(and(eq(schema.alertChannels.userId, j.userId), eq(schema.alertChannels.kind, "github"), eq(schema.alertChannels.enabled, true)));
      const fixer = channels.some((c) => c.project && matchesProject(c.project, j.project));
      // An agent that already claimed this project is on it: no second fixer (same rule as Send to my agent now).
      const { claimFor, claimsFor } = await import("./claims");
      const held = j.project ? Boolean(claimFor(await claimsFor(j.userId), j.project)) : false;
      if (firstOfEpisode && !held && fixer) {
        const page = await pageGithub(j.userId, { ...j, alertKey: n.key }, n.text);
        if (page.ok) {
          await db.update(schema.alerts).set({ payload: sql`${schema.alerts.payload} || ${JSON.stringify({ deferred: "pager" })}::jsonb` }).where(eq(schema.alerts.id, row.id));
          return;
        }
        text += `\nSpooky couldn't start the GitHub fix job: ${page.reason ?? "request failed"}`;
      } else {
        const why = noFixReason({ project: j.project, fixer, held });
        if (why) text += `\n${why}`;
      }
    }
    // Agent first: a listening agent hears it now; the person only if it is still broken in 30 min.
    if (kind !== "job_recovered" && kind !== "job_value" && firstOfEpisode) {
      const { shouldDeferToAgent } = await import("./agent-first");
      if (await shouldDeferToAgent(j.userId, j.project)) return hold({ deferred: "agent", text }, "alert.deferred_to_agent");
    }
    // A job that is gone for good keeps alerting until someone retires it: let the person do it from the alert itself.
    // A missing master key must never cost the alert itself: send it without the link.
    if (kind === "job_quiet") { try { text += `\nJob gone for good? Retire it here: ${retireUrl(j.userId, j.id)}`; } catch { /* no link */ } }
    const results = await deliverToPerson(j.userId, { subject: n.subject, text, link, priority: n.priority }, { source: "checkins", project: j.project, jobId: j.id, kind, class: cls });
    if (results.suppressed) {
      await markSuppressed(row.id, { deliveries: [] });
      return;
    }
    const anyOk = results.some((r) => r.ok);
    await db
      .update(schema.alerts)
      .set({ sentAt: anyOk ? new Date() : null, error: anyOk ? null : (results.map((r) => `${r.kind}: ${r.reason ?? "failed"}`).join("; ") || "no channel").slice(0, 200), payload: sql`${schema.alerts.payload} || ${JSON.stringify({ deliveries: results })}::jsonb` })
      .where(eq(schema.alerts.id, row.id));
    await appendAudit({ actor: "system:checkins", userId: j.userId, action: anyOk ? "alert.sent" : "alert.failed", target: `alert:${row.id}`, after: { kind, job: j.name, channels: results.map((r) => `${r.kind}:${r.ok ? "ok" : "failed"}`) } });
    if (anyOk) await track(j.userId, "alert_sent", { kind });
  } catch (err) {
    console.error("[checkins] notify failed", kind, (err as Error).message);
  }
}
