import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Actor } from "./actor";
import { appendAudit } from "./audit";
import { ApiError } from "@/lib/api-error";

type Window = { id: string; startsAt: string; endsAt: string; reason: string };
type QuietState = { quiet: boolean; window: Window | null; next: Window | null };
type Row = typeof schema.quietWindows.$inferSelect;

const publicWindow = (row: Row): Window => ({
  id: row.id,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
  reason: row.reason,
});

async function windowsFor(userId: string): Promise<Row[]> {
  return getDb().select().from(schema.quietWindows).where(eq(schema.quietWindows.userId, userId));
}

export async function quietNow(userId: string, nowMs: number): Promise<QuietState> {
  const rows = await windowsFor(userId);
  const live = rows.filter((row) => Math.min(row.endsAt.getTime(), row.endedAt?.getTime() ?? Infinity) > nowMs);
  const active = live.filter((row) => row.startsAt.getTime() <= nowMs).sort((a, b) => Math.min(b.endsAt.getTime(), b.endedAt?.getTime() ?? Infinity) - Math.min(a.endsAt.getTime(), a.endedAt?.getTime() ?? Infinity))[0];
  const next = live.filter((row) => row.startsAt.getTime() > nowMs).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())[0];
  return { quiet: Boolean(active), window: active ? publicWindow(active) : null, next: next ? publicWindow(next) : null };
}

const isoWithOffset = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;
function parseTime(value: unknown): Date | null {
  if (typeof value !== "string" || !isoWithOffset.test(value)) return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const lastDay = new Date(0);
  lastDay.setUTCFullYear(year, month, 0);
  if (month < 1 || month > 12 || day < 1 || day > lastDay.getUTCDate()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export async function setQuiet(actor: Actor, input: { start?: unknown; end?: unknown; reason?: unknown } | null): Promise<QuietState> {
  const now = new Date();
  const start = input?.start === "now" ? now : parseTime(input?.start);
  const end = parseTime(input?.end);
  const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
  const hasControl = typeof input?.reason === "string" && /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(input.reason);
  if (!start || !end || end <= start || end.getTime() - start.getTime() > 12 * 60 * 60 * 1000 || start.getTime() - now.getTime() > 7 * 24 * 60 * 60 * 1000 || !reason || reason.length > 120 || hasControl) {
    throw new ApiError(400, "bad_quiet_window", "Send start and end as offset ISO times, up to 12 hours apart and 7 days ahead, with a reason of 1 to 120 characters.");
  }
  const db = getDb();
  const lock = sql`select pg_advisory_xact_lock(hashtextextended(${sql.param(actor.userId)}, 0))`;
  // The count gets a fresh snapshot after the per-user lock has been acquired.
  const inserted = await db.transaction(async (tx) => {
    await tx.execute(lock);
    return tx.execute(sql`insert into quiet_windows (user_id, starts_at, ends_at, reason, created_by)
        select ${actor.userId}, ${start.toISOString()}::timestamptz, ${end.toISOString()}::timestamptz, ${reason}, ${actor.label}
        where ${start.toISOString()}::timestamptz <= ${now.toISOString()}::timestamptz
          or (select count(*) from quiet_windows
            where user_id = ${actor.userId} and ended_at is null and starts_at > ${now.toISOString()}::timestamptz) < 10
        returning id`);
  });
  const id = (inserted.rows[0] as { id?: string } | undefined)?.id;
  if (!id) throw new ApiError(400, "too_many_quiet_windows", "At most 10 upcoming quiet windows are allowed.");
  const created: Row = { id, userId: actor.userId, startsAt: start, endsAt: end, reason, createdBy: actor.label, createdAt: now, endedAt: null };
  await getDb().insert(schema.events).values({ userId: actor.userId, name: "quiet.set", properties: { id: created.id } });
  await appendAudit({ actor: actor.label, userId: actor.userId, action: "quiet.set", target: `quiet:${created.id}`, before: null, after: publicWindow(created) });
  return quietNow(actor.userId, now.getTime());
}

export async function endQuiet(actor: Actor, input: { id?: unknown } | null): Promise<QuietState> {
  const id = typeof input?.id === "string" ? input.id.trim() : "";
  if (!id) throw new ApiError(400, "id_required", "id required");
  const now = new Date();
  let ended: Row | undefined;
  try {
    [ended] = await getDb().update(schema.quietWindows).set({ endedAt: now }).where(and(
      eq(schema.quietWindows.id, id),
      eq(schema.quietWindows.userId, actor.userId),
      isNull(schema.quietWindows.endedAt),
      gt(schema.quietWindows.endsAt, now),
    )).returning();
  } catch (err) {
    if ((err as { code?: string }).code === "22P02") throw new ApiError(400, "bad_quiet_window_id", "id must be a quiet window ID");
    throw err;
  }
  if (!ended) throw new ApiError(400, "quiet_window_not_found", "Active or upcoming quiet window not found.");
  await getDb().insert(schema.events).values({ userId: actor.userId, name: "quiet.ended", properties: { id } });
  await appendAudit({ actor: actor.label, userId: actor.userId, action: "quiet.ended", target: `quiet:${id}`, before: publicWindow(ended), after: { id, endedAt: now.toISOString() } });
  return quietNow(actor.userId, now.getTime());
}
