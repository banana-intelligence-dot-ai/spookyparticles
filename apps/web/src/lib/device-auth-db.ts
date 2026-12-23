/** Agent sign-in wired to the real database, session store, audit log and analytics. */
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { and, desc, eq, gt, like, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { API_KEY_PREFIX } from "./actor";
import { appendAudit } from "./audit";
import { track } from "./analytics/server";
import { cleanArrival, recordUsage, rememberArrival } from "./analytics/usage";
import { randomToken, sha256Hex } from "./crypto";
import { createDeviceHandlers, START_LIMIT, type AuditRow, type DeviceAccess, type DeviceDeps, type DeviceStore } from "./device-auth";
import { createIpLimiter } from "./ip-limit";
import { appUrl } from "./env";
import { requireActor } from "./require-actor";

const v = schema.verification;
const WRITE_KEY_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/** Log-only counts run after the response, so no request waits on a log insert. */
function defer(job: () => Promise<unknown>): void {
  try {
    after(job);
  } catch {
    // Counting must never break the request.
  }
}

/** Of the rows a purge returned, the code records nobody approved or denied. Counts only. */
export function countExpiredUnapproved(rows: { identifier: string; value: string }[]): number {
  return rows.filter((r) => r.identifier.startsWith("device:") && /"status":"pending"/.test(r.value)).length;
}

const store: DeviceStore = {
  async insert(rows, opts) {
    const values = rows.map((r) => ({ id: randomUUID(), ...r }));
    if (!opts) {
      await getDb().insert(v).values(values);
      return true;
    }
    // Global cap: the live count and the insert run under one advisory lock, so they are atomic.
    return getDb().transaction(async (tx) => {
      await tx.execute(lockSql("device-start-global"));
      const counted = await tx.execute(liveDeviceCountSql(opts.now));
      if (Number((counted.rows[0] as { n?: number } | undefined)?.n ?? 0) >= opts.maxLive) return false;
      await tx.insert(v).values(values);
      return true;
    });
  },
  async get(identifier, now) {
    const [row] = await getDb()
      .select({ value: v.value, expiresAt: v.expiresAt })
      .from(v)
      .where(and(eq(v.identifier, identifier), gt(v.expiresAt, now)))
      .orderBy(desc(v.createdAt))
      .limit(1);
    return row ?? null;
  },
  async compareAndSet(identifier, expected, next, now) {
    // One statement, so the database serializes concurrent writers: only one can match `expected`.
    const changed = await getDb()
      .update(v)
      .set({ value: next, updatedAt: now })
      .where(and(eq(v.identifier, identifier), eq(v.value, expected), gt(v.expiresAt, now)))
      .returning({ id: v.id });
    return changed.length === 1;
  },
  async purgeExpired(now) {
    const gone = await getDb()
      .delete(v)
      .where(and(or(like(v.identifier, "device:%"), like(v.identifier, "device-user:%"), like(v.identifier, "device-start:%")), lt(v.expiresAt, now)))
      .returning({ identifier: v.identifier, value: v.value });
    // Only the code records themselves, and only ones nobody approved or denied. Nothing else is kept.
    return countExpiredUnapproved(gone);
  },
  async expiredExists(identifier, now) {
    const [row] = await getDb()
      .select({ id: v.id })
      .from(v)
      .where(and(eq(v.identifier, identifier), lte(v.expiresAt, now)))
      .limit(1);
    return Boolean(row);
  },
};

// ---------------------------------------------------------------------------
// The two steps that must hold across server instances and concurrent requests. Each runs as one
// database transaction: first a transaction-scoped advisory lock on a key,
// then one statement that checks the count and writes. Read committed takes a fresh snapshot per
// statement, so the second statement sees every write the previous lock holder committed. The
// SQL builders are exported so they can be run against a real Postgres in a test.
// ---------------------------------------------------------------------------

const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

export function lockSql(key: string): SQL {
  return sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

export function liveDeviceCountSql(now: Date): SQL {
  return sql`select count(*)::int as n from verification where identifier like 'device:%' and expires_at > ${ts(now)}`;
}

export function writeApprovalsSql(userId: string, since: Date): SQL {
  return sql`select count(*)::int as n from audit_log
    where user_id = ${userId} and action in ('device.approved', 'oauth.approved') and created_at >= ${ts(since)}
      and after @> ${JSON.stringify({ access: "write" })}::jsonb`;
}

/** The compare-and-set and its audit row in one statement; with a limit, only while under it. */
export function commitDecisionSql(c: Parameters<DeviceDeps["commitDecision"]>[0]): SQL {
  const a: AuditRow = c.audit;
  const underLimit = c.writeLimit ? sql`and (${writeApprovalsSql(c.writeLimit.userId, c.writeLimit.since)}) < ${c.writeLimit.max}` : sql``;
  return sql`with flipped as (
      update verification set value = ${c.next}, updated_at = ${ts(c.now)}
      where identifier = ${c.identifier} and value = ${c.expected} and expires_at > ${ts(c.now)} ${underLimit}
      returning id
    )
    insert into audit_log (actor, user_id, action, target, before, after)
    select ${a.actor}, ${a.userId}, ${a.action}, ${a.target}, null, ${JSON.stringify(a.after ?? null)}::jsonb from flipped
    returning id`;
}

/** Per-IP start limit, in this server's memory only. The IP is never written to the database, a log or an event. */
const allowStart = createIpLimiter(START_LIMIT);

const commitDecision: DeviceDeps["commitDecision"] = async (c) => {
  const db = getDb();
  // Write approvals by one person queue on that person; everything else needs no lock.
  const lockKey = c.writeLimit ? `device-write:${c.writeLimit.userId}` : `device-decide:${c.identifier}`;
  const done = await db.transaction(async (tx) => {
    await tx.execute(lockSql(lockKey));
    return tx.execute(commitDecisionSql(c));
  });
  if (done.rows.length === 1) return "ok";
  if (c.writeLimit) {
    const counted = await db.execute(writeApprovalsSql(c.writeLimit.userId, c.writeLimit.since));
    if (Number((counted.rows[0] as { n?: number } | undefined)?.n ?? 0) >= c.writeLimit.max) return "limit";
  }
  return "lost";
};

export const deviceHandlers = createDeviceHandlers({
  store,
  origin: appUrl,
  requireActor,
  allowStart,
  async mintKey(userId, name, access: DeviceAccess) {
    // Same shape as POST /api/v1/api-keys: shown once and stored only as a hash.
    const key = `${API_KEY_PREFIX}${randomToken(32)}`;
    const scopes: ("read" | "write")[] = access === "write" ? ["read", "write"] : ["read"];
    const expiresAt = access === "write" ? new Date(Date.now() + WRITE_KEY_TTL_MS) : null;
    const [row] = await getDb()
      .insert(schema.apiKeys)
      .values({ userId, name, hashedKey: sha256Hex(key), prefix: key.slice(0, 7), scopes, expiresAt })
      .returning({ id: schema.apiKeys.id, name: schema.apiKeys.name, prefix: schema.apiKeys.prefix, scopes: schema.apiKeys.scopes, expiresAt: schema.apiKeys.expiresAt });
    return { ...row, key };
  },
  commitDecision,
  audit: appendAudit,
  async trackStart(client, access) {
    await track("anon:device", "agent_signin_started", { client, access });
  },
  async track(userId, scopes) {
    await track(userId, "agent_key_created", { scopes: scopes.join(","), via: "device" });
  },
  async trackViewed(result) {
    defer(() => recordUsage({ event: "device_code_viewed", userId: null, props: { result } }));
  },
  async trackExpired(count) {
    defer(() => recordUsage({ event: "device_codes_expired", userId: null, props: { count, approved: false } }));
  },
  async rememberArrival(userId, ref) {
    await rememberArrival(userId, cleanArrival({ ref, path: "/setup.md" }));
  },
});
