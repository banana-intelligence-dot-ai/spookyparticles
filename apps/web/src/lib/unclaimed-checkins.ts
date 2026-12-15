import { sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Actor } from "@/lib/actor";
import { ApiError } from "@/lib/api-error";
import { cleanJobTiming } from "@/lib/checkin-create";
import { auditInsert } from "@/lib/audit";
import { insertJobRow, pingDueAt, pingUrlFor, type PingKind } from "@/lib/checkins";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { createWindowLimiter } from "@/lib/ip-limit";
import {
  ALARM_SHARE,
  CLAIM_TRIES_PER_HOUR,
  GLOBAL_LIVE_CAP,
  GLOBAL_PER_HOUR,
  PING_MIN_GAP_SECONDS,
  PING_PER_DAY,
  UNCLAIMED_TTL_HOURS,
} from "@/lib/unclaimed-limits";

type UnclaimedInput = {
  name?: unknown;
  periodMinutes?: unknown;
  graceMinutes?: unknown;
  schedule?: unknown;
  timeZone?: unknown;
  client?: unknown;
};

type StoredUnclaimed = {
  id: string;
  token: string;
  name: string;
  periodMinutes: number;
  graceMinutes: number;
  schedule: string | null;
  timeZone: string | null;
  client: string | null;
  createdAt: Date;
  expiresAt: Date;
  pingCount: number;
  okTotal: number;
  failedTotal: number;
  dayPings: number;
  dayStartedAt: Date | null;
  lastPingAt: Date | null;
  lastPingKind: PingKind | null;
  claimedAt: Date | null;
  claimedJobId?: string | null;
};

const claimTries = createWindowLimiter({ limits: [{ count: CLAIM_TRIES_PER_HOUR, perSeconds: 3600 }] });
const ts = (date: Date) => sql`${date.toISOString()}::timestamptz`;
const date = (value: unknown): Date => value instanceof Date ? value : new Date(String(value));
const nullableDate = (value: unknown): Date | null => value == null ? null : date(value);

function row(raw: Record<string, unknown>): StoredUnclaimed {
  return {
    id: String(raw.id),
    token: String(raw.token),
    name: String(raw.name),
    periodMinutes: Number(raw.period_minutes),
    graceMinutes: Number(raw.grace_minutes),
    schedule: raw.schedule == null ? null : String(raw.schedule),
    timeZone: raw.time_zone == null ? null : String(raw.time_zone),
    client: raw.client == null ? null : String(raw.client),
    createdAt: date(raw.created_at),
    expiresAt: date(raw.expires_at),
    pingCount: Number(raw.ping_count ?? 0),
    okTotal: Number(raw.ok_total ?? 0),
    failedTotal: Number(raw.failed_total ?? 0),
    dayPings: Number(raw.day_pings ?? 0),
    dayStartedAt: nullableDate(raw.day_started_at),
    lastPingAt: nullableDate(raw.last_ping_at),
    lastPingKind: raw.last_ping_kind == null ? null : raw.last_ping_kind as PingKind,
    claimedAt: nullableDate(raw.claimed_at),
    claimedJobId: raw.claimed_job_id == null ? null : String(raw.claimed_job_id),
  };
}

function resultRows(result: unknown): Record<string, unknown>[] {
  return ((result as { rows?: Record<string, unknown>[] })?.rows ?? []);
}

export function unclaimedDisabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.SP_UNCLAIMED_DISABLED === "1";
}

export const UNCLAIMED_DISABLED_ERROR = {
  error: { code: "disabled", message: "Unclaimed check-in links are turned off. Sign in and make check-ins with a key: https://spookyparticles.com/setup.md" },
} as const;

export function unclaimedCreateLockSql(): SQL {
  return sql`select pg_advisory_xact_lock(hashtextextended('unclaimed-create', 0))`;
}

export function createUnclaimedSql(input: { token: string; claimCodeHash: string; name: string; periodMinutes: number; graceMinutes: number; schedule: string | null; timeZone: string | null; client: string | null }, now: Date, expiresAt: Date): SQL {
  return sql`insert into unclaimed_checkins
      (token, claim_code_hash, name, period_minutes, grace_minutes, schedule, time_zone, client, created_at, expires_at)
    select ${input.token}, ${input.claimCodeHash}, ${input.name}, ${input.periodMinutes}, ${input.graceMinutes}, ${input.schedule}, ${input.timeZone}, ${input.client}, ${ts(now)}, ${ts(expiresAt)}
    where (select count(*) from unclaimed_checkins where claimed_at is null and expires_at > ${ts(now)}) < ${GLOBAL_LIVE_CAP}
      and (select count(*) from unclaimed_checkins where created_at > ${ts(new Date(now.getTime() - 3_600_000))}) < ${GLOBAL_PER_HOUR}
    returning id`;
}

function cleanInput(input: UnclaimedInput, now: Date) {
  const timing = cleanJobTiming(input as Record<string, unknown>, now.getTime());
  const client = input.client == null ? null : typeof input.client === "string" && /^[a-z0-9-]{1,32}$/.test(input.client) ? input.client : null;
  return { ...timing, client };
}

export async function createUnclaimed(input: UnclaimedInput, now: Date): Promise<{ token: string; claimCode: string; expiresAt: Date } | "cap"> {
  const clean = cleanInput(input, now);
  const token = randomToken(18);
  const claimCode = randomToken(16);
  const expiresAt = new Date(now.getTime() + UNCLAIMED_TTL_HOURS * 3_600_000);
  const db = getDb();
  const inserted = await db.transaction(async (tx) => {
    await tx.execute(unclaimedCreateLockSql());
    return tx.execute(createUnclaimedSql({ ...clean, token, claimCodeHash: sha256Hex(claimCode) }, now, expiresAt));
  });
  return resultRows(inserted).length === 1 ? { token, claimCode, expiresAt } : "cap";
}

export function recordUnclaimedPingSql(token: string, kind: PingKind, now: Date, counts: { ok: number | null; failed: number | null } = { ok: null, failed: null }): SQL {
  return sql`with upd as (
      update unclaimed_checkins
      set ping_count = ping_count + 1,
          ok_total = ok_total + ${counts.ok ?? 0},
          failed_total = failed_total + ${counts.failed ?? 0},
          last_ping_at = ${ts(now)},
          last_ping_kind = ${kind},
          day_started_at = case when day_started_at is null or day_started_at <= ${ts(new Date(now.getTime() - 86_400_000))} then ${ts(now)} else day_started_at end,
          day_pings = case when day_started_at is null or day_started_at <= ${ts(new Date(now.getTime() - 86_400_000))} then 1 else day_pings + 1 end
      where token = ${token} and claimed_at is null and expires_at > ${ts(now)}
        and (last_ping_at is null or last_ping_at <= ${ts(new Date(now.getTime() - PING_MIN_GAP_SECONDS * 1000))})
        and (day_started_at is null or day_started_at <= ${ts(new Date(now.getTime() - 86_400_000))} or day_pings < ${PING_PER_DAY})
      returning *
    )
    select upd.*, true as accepted from upd
    union all
    select u.*, false as accepted from unclaimed_checkins u
    where u.token = ${token} and u.claimed_at is null and u.expires_at > ${ts(now)}
      and not exists (select 1 from upd)
    limit 1`;
}

export function unclaimedByTokenSql(token: string, now: Date): SQL {
  return sql`select * from unclaimed_checkins where token = ${token} and claimed_at is null and expires_at > ${ts(now)} limit 1`;
}

export type UnclaimedPingResult =
  | { ok: true; name: string; pings: number; expiresAt: string }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "unknown" };

export async function recordUnclaimedPing(token: string, kind: PingKind, now: Date, counts: { ok: number | null; failed: number | null } = { ok: null, failed: null }): Promise<UnclaimedPingResult> {
  if (!token || token.length > 200) return { ok: false, reason: "unknown" };
  const db = getDb();
  const raw = resultRows(await db.execute(recordUnclaimedPingSql(token, kind, now, counts)))[0];
  if (!raw) return { ok: false, reason: "unknown" };
  const saved = row(raw);
  if (raw.accepted === true) {
    return { ok: true, name: saved.name, pings: saved.pingCount, expiresAt: saved.expiresAt.toISOString() };
  }
  const gap = saved.lastPingAt ? saved.lastPingAt.getTime() + PING_MIN_GAP_SECONDS * 1000 - now.getTime() : 0;
  const day = saved.dayPings >= PING_PER_DAY && saved.dayStartedAt ? saved.dayStartedAt.getTime() + 86_400_000 - now.getTime() : 0;
  return { ok: false, reason: "rate_limited", retryAfterSeconds: Math.max(1, Math.ceil(Math.max(gap, day) / 1000)) };
}

export async function unclaimedStatusByToken(token: string, now: Date = new Date()) {
  if (!token || token.length > 200) return null;
  const raw = resultRows(await getDb().execute(unclaimedByTokenSql(token, now)))[0];
  if (!raw) return null;
  const saved = row(raw);
  return {
    name: saved.name,
    owner: null,
    status: "unclaimed" as const,
    lastCheckIn: saved.lastPingAt?.toISOString() ?? null,
    lastResult: saved.lastPingKind,
    lastNote: null,
    nextDue: null,
    pausedUntil: null,
    failRateBreached: false,
    okCount24h: null,
    failedCount24h: null,
    failRate24h: null,
    claimed: false as const,
    pings: saved.pingCount,
    expiresAt: saved.expiresAt.toISOString(),
  };
}

export function unclaimedClaimLockSql(hash: string): SQL {
  return sql`select pg_advisory_xact_lock(hashtextextended('unclaimed-claim:' || ${hash}, 0))`;
}

export function claimUnclaimedSql(userId: string, hash: string, now: Date): SQL {
  return sql`with target as materialized (
      select * from unclaimed_checkins
      where claim_code_hash = ${hash} and claimed_at is null and expires_at > ${ts(now)}
    ), claimed as (
      update unclaimed_checkins as u
      set claimed_at = ${ts(now)}, claimed_by = ${userId}, name = ''
      from target
      where u.id = target.id and u.claimed_at is null and u.expires_at > ${ts(now)}
      returning target.*
    )
    select * from claimed`;
}

export function unclaimedByClaimHashSql(hash: string): SQL {
  return sql`select * from unclaimed_checkins where claim_code_hash = ${hash} limit 1`;
}

export function previewUnclaimedSql(hash: string, now: Date): SQL {
  return sql`select * from unclaimed_checkins where claim_code_hash = ${hash} and expires_at > ${ts(now)} limit 1`;
}

function allowClaimTry(actor: Actor) {
  if (!claimTries(actor.userId)) throw new ApiError(429, "rate_limited", "Too many claim attempts. Try again in an hour.");
}

function claimCodeHash(code: string): string {
  if (!code.trim() || code.length > 200) throw new ApiError(404, "not_found", "That claim code was not found or has expired.");
  return sha256Hex(code);
}

export async function claimUnclaimed(actor: Actor, code: string, now: Date) {
  if (unclaimedDisabled()) throw new ApiError(503, UNCLAIMED_DISABLED_ERROR.error.code, UNCLAIMED_DISABLED_ERROR.error.message);
  const hash = claimCodeHash(code);
  allowClaimTry(actor);
  const db = getDb();
  return db.transaction(async (tx) => {
    await tx.execute(unclaimedClaimLockSql(hash));
    const claimedRaw = resultRows(await tx.execute(claimUnclaimedSql(actor.userId, hash, now)))[0];
    if (!claimedRaw) {
      const previous = resultRows(await tx.execute(unclaimedByClaimHashSql(hash)))[0];
      if (previous?.claimed_at != null) throw new ApiError(409, "already_claimed", "This check-in link was already claimed.");
      throw new ApiError(404, "not_found", "That claim code was not found or has expired.");
    }
    const claimed = row(claimedRaw);
    const lastAt = claimed.lastPingAt;
    const kind = claimed.lastPingKind;
    const initial = lastAt && kind && kind !== "fail" ? {
      status: "up" as const,
      lastPingAt: lastAt,
      lastPingKind: kind,
      nextDueAt: new Date(pingDueAt(kind, claimed.periodMinutes, null, lastAt.getTime(), claimed.schedule, claimed.timeZone ?? "UTC", "manual")),
      missCount: 0,
      updatedAt: now,
    } : undefined;
    const [job] = await insertJobRow({
      userId: actor.userId, name: claimed.name, factory: null, metricName: null,
      periodMinutes: claimed.periodMinutes, graceMinutes: claimed.graceMinutes,
      project: null, owner: null, alertMode: "normal", maxRunMinutes: null, minCount: null,
      failRateThreshold: 10, failRateMinAttempts: 5,
      mode: "total", cap: null, resetText: null, dailyThreshold: null, milestone: null,
      schedule: claimed.schedule, timeZone: claimed.timeZone, probe: null, actor: actor.label,
    }, { db: tx as never, token: claimed.token, createdAt: now, initial }).returning();
    if (!job) throw new Error("check-in claim failed");
    if (lastAt && kind) {
      await tx.insert(schema.checkinPings).values({ jobId: job.id, kind, note: null, count: null, value: null, at: lastAt });
    }
    await tx.update(schema.unclaimedCheckins).set({ claimedJobId: job.id }).where(sql`${schema.unclaimedCheckins.id} = ${claimed.id}`);
    await auditInsert({ actor: actor.label, userId: actor.userId, action: "checkin.claimed", target: `checkin:${job.id}`, after: { name: claimed.name, pings: claimed.pingCount } }, tx as never);
    return { id: job.id, name: job.name, pingUrl: pingUrlFor(job.token) };
  });
}

export async function previewClaim(actor: Actor, code: string, now: Date) {
  if (unclaimedDisabled()) throw new ApiError(503, UNCLAIMED_DISABLED_ERROR.error.code, UNCLAIMED_DISABLED_ERROR.error.message);
  const hash = claimCodeHash(code);
  allowClaimTry(actor);
  const raw = resultRows(await getDb().execute(previewUnclaimedSql(hash, now)))[0];
  if (!raw) throw new ApiError(404, "not_found", "That claim code was not found or has expired.");
  if (raw.claimed_at != null) return { claimed: true as const };
  const saved = row(raw);
  return { name: saved.name, client: saved.client, createdAt: saved.createdAt.toISOString(), pings: saved.pingCount, lastCheckIn: saved.lastPingAt?.toISOString() ?? null, expiresAt: saved.expiresAt.toISOString(), claimed: false as const };
}

export function liveUnclaimedCountSql(now: Date): SQL {
  return sql`select count(*)::int as count from unclaimed_checkins where claimed_at is null and expires_at > ${ts(now)}`;
}

export async function liveUnclaimedCount(now: Date): Promise<number> {
  const raw = resultRows(await getDb().execute(liveUnclaimedCountSql(now)))[0];
  return Number(raw?.count ?? 0);
}

export function unclaimedAlarm(count: number) {
  return { ok: count < ALARM_SHARE * GLOBAL_LIVE_CAP, note: `${count} of ${GLOBAL_LIVE_CAP} live unclaimed check-in links` };
}

export { purgeExpiredUnclaimed } from "@/lib/purge";
