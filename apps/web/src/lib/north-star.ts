import { randomUUID } from "node:crypto";
import { and, eq, isNull, like, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { pacificDay } from "@/lib/checkin-stats";

const DAY_MS = 24 * 60 * 60 * 1_000;
const CHANNEL_WINDOW_MS = 30 * DAY_MS;
const CLAIM_WINDOW_MS = 10 * 60 * 1_000;

type AppRow = {
  userId: string;
  name: string;
  source: "job" | "node";
  status: string | null;
};

type ChannelRow = {
  userId: string;
  project: string | null;
  enabled: boolean;
  lastError: string | null;
  lastOkAt: Date | null;
};

type SentAlertRow = {
  userId: string;
  error: string | null;
};

export type NorthStarInput = {
  apps: readonly AppRow[];
  channels: readonly ChannelRow[];
  sentAlerts: readonly SentAlertRow[];
};

export type NorthStarCell = {
  watched: number;
  working: number;
  accounts: number;
};

export type NorthStarTally = {
  prod: { ours: NorthStarCell; outside: NorthStarCell };
  dev: { ours: NorthStarCell; outside: NorthStarCell };
};

export function parseIds(value: string | undefined): Set<string> {
  return new Set((value ?? "").split(",").map((id) => id.trim()).filter(Boolean));
}

export function isWorkingChannel(row: ChannelRow, nowMs: number): boolean {
  const lastOkMs = row.lastOkAt?.getTime();
  return row.enabled && row.lastError === null && lastOkMs !== undefined
    && lastOkMs >= nowMs - CHANNEL_WINDOW_MS && lastOkMs <= nowMs;
}

const normalized = (name: string) => name.trim().toLowerCase();

function blankTally(): NorthStarTally {
  const cell = (): NorthStarCell => ({ watched: 0, working: 0, accounts: 0 });
  return {
    prod: { ours: cell(), outside: cell() },
    dev: { ours: cell(), outside: cell() },
  };
}

export function tallyNorthStar(input: NorthStarInput, ours: ReadonlySet<string>, dev: ReadonlySet<string>): NorthStarTally {
  const appsByUser = new Map<string, Set<string>>();
  for (const row of input.apps) {
    if (row.source === "job" && (row.status === "paused" || row.status === "retired")) continue;
    const name = normalized(row.name);
    if (!name) continue;
    const apps = appsByUser.get(row.userId) ?? new Set<string>();
    apps.add(name);
    appsByUser.set(row.userId, apps);
  }

  const delivered = new Set(input.sentAlerts.filter((row) => row.error === null).map((row) => row.userId));
  const globalChannels = new Set<string>();
  const projectsByUser = new Map<string, Set<string>>();
  for (const row of input.channels) {
    if (!row.enabled || row.lastError !== null || row.lastOkAt === null) continue;
    const project = normalized(row.project ?? "");
    if (!project) {
      globalChannels.add(row.userId);
      continue;
    }
    const projects = projectsByUser.get(row.userId) ?? new Set<string>();
    projects.add(project);
    projectsByUser.set(row.userId, projects);
  }

  const tally = blankTally();
  for (const [userId, apps] of appsByUser) {
    const environment = dev.has(userId) ? "dev" : "prod";
    const owner = ours.has(userId) ? "ours" : "outside";
    const cell = tally[environment][owner];
    cell.watched += apps.size;
    const projects = projectsByUser.get(userId);
    let working = 0;
    for (const app of apps) {
      if (delivered.has(userId) || globalChannels.has(userId) || projects?.has(app)) working += 1;
    }
    cell.working += working;
    if (working > 0) cell.accounts += 1;
  }
  return tally;
}

export async function loadNorthStar(nowMs: number): Promise<NorthStarTally> {
  const db = getDb();
  const now = new Date(nowMs);
  const sevenDaysAgo = new Date(nowMs - 7 * DAY_MS);
  const thirtyDaysAgo = new Date(nowMs - CHANNEL_WINDOW_MS);
  const [jobs, nodes, channels, sentAlerts] = await Promise.all([
    db.select({
      userId: schema.checkinJobs.userId,
      name: sql<string>`coalesce(nullif(trim(${schema.checkinJobs.project}), ''), ${schema.checkinJobs.name})`,
      status: schema.checkinJobs.status,
    }).from(schema.checkinJobs).where(notInArray(schema.checkinJobs.status, ["paused", "retired"])),
    db.select({ userId: schema.nodes.userId, name: schema.nodes.name }).from(schema.nodes).where(and(
      eq(schema.nodes.kind, "project"),
      like(schema.nodes.externalKey, "vercel:project:%"),
      sql`${schema.nodes.lastSeenAt} >= ${sevenDaysAgo}`,
      sql`${schema.nodes.lastSeenAt} <= ${now}`,
    )),
    db.select({
      userId: schema.alertChannels.userId,
      project: schema.alertChannels.project,
      enabled: schema.alertChannels.enabled,
      lastError: schema.alertChannels.lastError,
      lastOkAt: schema.alertChannels.lastOkAt,
    }).from(schema.alertChannels).where(and(
      eq(schema.alertChannels.enabled, true),
      isNull(schema.alertChannels.lastError),
      sql`${schema.alertChannels.lastOkAt} >= ${thirtyDaysAgo}`,
      sql`${schema.alertChannels.lastOkAt} <= ${now}`,
    )),
    db.select({ userId: schema.alerts.userId, error: schema.alerts.error }).from(schema.alerts).where(and(
      isNull(schema.alerts.error),
      sql`${schema.alerts.sentAt} >= ${thirtyDaysAgo}`,
      sql`${schema.alerts.sentAt} <= ${now}`,
    )),
  ]);
  return tallyNorthStar({
    apps: [
      ...jobs.map((row) => ({ ...row, source: "job" as const })),
      ...nodes.map((row) => ({ ...row, source: "node" as const, status: null })),
    ],
    channels: channels.filter((row) => isWorkingChannel(row, nowMs)),
    sentAlerts,
  }, parseIds(process.env.SPOOKY_OUR_USER_IDS), parseIds(process.env.SPOOKY_DEV_USER_IDS));
}

export async function recordNorthStarDaily(_nowMs: number): Promise<NorthStarTally | null> {
  const db = getDb();
  const clock = await db.execute(sql`select now() as now`);
  const clockValue = clock.rows[0]?.now;
  const nowMs = (clockValue instanceof Date ? clockValue : new Date(String(clockValue))).getTime();
  if (!Number.isFinite(nowMs)) throw new Error("Database clock returned an invalid timestamp");

  const now = new Date(nowMs);
  const claimCutoff = new Date(nowMs - CLAIM_WINDOW_MS);
  const day = pacificDay(nowMs);
  const heartbeatName = `north_star:${day}`;
  const tokenDetail = `${day}:${randomUUID()}`;
  const recorded = await db.execute(sql`select 1 from events
    where name = 'north_star' and properties->>'day' = ${day}
    limit 1`);
  if (recorded.rows.length > 0) return null;

  const claimed = await db.execute(sql`insert into system_heartbeats (name, last_run_at, last_ok, detail)
    values (${heartbeatName}, ${now}, false, ${tokenDetail})
    on conflict (name) do update set
      last_run_at = excluded.last_run_at,
      last_ok = false,
      detail = excluded.detail
    where split_part(system_heartbeats.detail, ':', 1) is distinct from ${day}
      or (system_heartbeats.last_ok = false
        and system_heartbeats.last_run_at < ${claimCutoff})
    returning name`);
  if (claimed.rows.length === 0) return null;

  try {
    const tally = await loadNorthStar(nowMs);
    const properties = { day, v: 1, ...tally };
    const inserted = await db.execute(sql`with finished as (
      update system_heartbeats set last_ok = true, last_run_at = ${now}
      where name = ${heartbeatName} and detail = ${tokenDetail} and last_ok = false
      returning 1
    )
    insert into events (user_id, name, properties)
      select null, 'north_star', ${JSON.stringify(properties)}::jsonb from finished
      where not exists (
        select 1 from events where name = 'north_star' and properties->>'day' = ${day}
      )
      returning id`);
    return inserted.rows.length > 0 ? tally : null;
  } catch (error) {
    await db.execute(sql`update system_heartbeats set last_run_at = to_timestamp(0)
      where name = ${heartbeatName} and detail = ${tokenDetail} and last_ok = false`);
    throw error;
  }
}
