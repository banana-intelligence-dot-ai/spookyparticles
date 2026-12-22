/**
 * "We found N Vercel crons. Watch them?" One read lists the crons on the account's installed Vercel
 * connections that no check-in watches yet. One accept creates one check-in per cron.
 * Read-only toward Vercel. Nothing here deletes. Every query is scoped by userId.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Actor } from "@/lib/actor";
import { ApiError } from "@/lib/api-error";
import { createJobFromBody } from "@/lib/checkin-create";
import { getAccessToken } from "@/lib/connections";
import { getDb, schema } from "@/db";
import { validateOutcomeInput } from "@/lib/probes";
import { listProjects, type VercelScope } from "@/lib/providers/vercel";
import { readVercelInstallMeta } from "@/lib/vercel-integration";
import { installCronRef, MAX_INSTALL_CRONS } from "@/lib/vercel-install-checkins";

export const CRONS_READ_FAILED = "Couldn't read your crons, try again";

export type FoundCron = { connectionId: string; projectId: string; projectName: string; path: string; schedule: string; timeZone: string };

type CronProject = { id: string; name: string; schedules?: { path: string; schedule: string; timeZone?: string | null }[]; schedulesKnown?: boolean; schedulesRefused?: boolean };
type CronOffer = { crons: FoundCron[]; schedulesRefused: boolean };

async function watchedSets(userId: string) {
  const jobs = await getDb().select({ externalRef: schema.checkinJobs.externalRef, projectId: schema.checkinJobs.vercelProjectId, path: schema.checkinJobs.path })
    .from(schema.checkinJobs).where(eq(schema.checkinJobs.userId, userId));
  return {
    refs: new Set(jobs.flatMap((j) => (j.externalRef ? [j.externalRef] : []))),
    paths: new Set(jobs.flatMap((j) => (j.projectId && j.path ? [`${j.projectId}:${j.path}`] : []))),
  };
}

/** Crons in these projects that no check-in watches. A cron the check-in rules would refuse is left out, so one bad cron never blocks the rest or the count. */
function unwatchedIn(sets: Awaited<ReturnType<typeof watchedSets>>, connectionId: string, projects: CronProject[], found = new Map<string, FoundCron>()) {
  for (const p of projects) for (const s of p.schedules ?? []) {
    const ref = installCronRef(p.id, s.path);
    try { validateOutcomeInput(s.schedule, s.timeZone ?? "UTC", null); } catch { continue; }
    if (sets.refs.has(ref) || sets.paths.has(`${p.id}:${s.path}`) || found.has(ref)) continue;
    found.set(ref, { connectionId, projectId: p.id, projectName: p.name, path: s.path, schedule: s.schedule, timeZone: s.timeZone ?? "UTC" });
  }
  return found;
}

/**
 * Live read, used only by the POST to confirm before it writes. With no Vercel connection it returns
 * at once and makes no Vercel call. Any failed or partial read throws: no partial list.
 */
async function findUnwatchedCronOffer(userId: string): Promise<CronOffer> {
  const db = getDb();
  const connections = await db.select().from(schema.connections)
    .where(and(eq(schema.connections.userId, userId), eq(schema.connections.provider, "vercel"), eq(schema.connections.status, "active")));
  const installs = connections.flatMap((c) => { const meta = readVercelInstallMeta(c.scopes); return meta ? [{ c, meta }] : []; });
  if (installs.length === 0) return { crons: [], schedulesRefused: false };
  const sets = await watchedSets(userId);
  const found = new Map<string, FoundCron>();
  let schedulesRefused = false;
  try {
    for (const { c, meta } of installs) {
      const scope: VercelScope = { kind: meta.teamId ? "team" : "user", id: meta.teamId ?? "", name: "", slug: "" };
      const listed = await listProjects(await getAccessToken(c.id), scope);
      // A page that failed would hide crons: refuse the whole read rather than offer a partial count.
      if (listed.projectsPageFailed || listed.truncated || listed.projects.some((p) => p.schedulesKnown !== true && p.schedulesRefused !== true)) throw new Error("incomplete project read");
      schedulesRefused = schedulesRefused || listed.schedulesRefused || listed.projects.some((p) => p.schedulesRefused === true);
      unwatchedIn(sets, c.id, listed.projects, found);
    }
  } catch {
    throw new ApiError(502, "vercel_read_failed", CRONS_READ_FAILED);
  }
  return { crons: [...found.values()].slice(0, MAX_INSTALL_CRONS), schedulesRefused };
}

export async function findUnwatchedCrons(userId: string): Promise<FoundCron[]> {
  return (await findUnwatchedCronOffer(userId)).crons;
}

/** Where the inventory sync leaves what it read, on the Vercel account node. */
export const CRON_OFFER_ATTRIBUTE = "vercel_cron_offer";
export type StoredCronOffer = { at: string; complete: boolean; schedulesRefused?: boolean; crons: { projectId: string; projectName: string; path: string; schedule: string; timeZone: string }[] };

/** Called by the inventory sync after every project of an install connection was read. Writes one attribute; no events row. */
export async function saveCronOffer(userId: string, connectionId: string, accountNodeId: string, projects: CronProject[], complete: boolean): Promise<void> {
  const known = complete && projects.every((p) => p.schedulesKnown === true || p.schedulesRefused === true);
  const schedulesRefused = projects.some((p) => p.schedulesRefused === true);
  const sets = await watchedSets(userId);
  const crons = [...unwatchedIn(sets, connectionId, projects).values()].slice(0, MAX_INSTALL_CRONS)
    .map(({ projectId, projectName, path, schedule, timeZone }) => ({ projectId, projectName, path, schedule, timeZone }));
  const value: StoredCronOffer = { at: new Date().toISOString(), complete: known, schedulesRefused, crons };
  await getDb().update(schema.nodes)
    .set({ attributes: sql`${schema.nodes.attributes} || ${JSON.stringify({ [CRON_OFFER_ATTRIBUTE]: value })}::jsonb` })
    .where(and(eq(schema.nodes.id, accountNodeId), eq(schema.nodes.userId, userId)));
}

/**
 * What the card shows: the list the last sync stored, minus anything watched since. Database only:
 * no Vercel call, no fetch. A missing or incomplete list gives nothing, so no card.
 */
export async function storedCronOffer(userId: string): Promise<CronOffer> {
  const db = getDb();
  const connections = await db.select().from(schema.connections)
    .where(and(eq(schema.connections.userId, userId), eq(schema.connections.provider, "vercel"), eq(schema.connections.status, "active")));
  const installs = connections.filter((c) => readVercelInstallMeta(c.scopes));
  if (installs.length === 0) return { crons: [], schedulesRefused: false };
  const nodes = await db.select({ attributes: schema.nodes.attributes }).from(schema.nodes)
    .where(and(eq(schema.nodes.userId, userId), eq(schema.nodes.kind, "provider_account")));
  const sets = await watchedSets(userId);
  const found = new Map<string, FoundCron>();
  let schedulesRefused = false;
  for (const c of installs) {
    const node = nodes.find((n) => n.attributes.connection_id === c.id && n.attributes.provider === "vercel");
    const stored = node?.attributes[CRON_OFFER_ATTRIBUTE] as StoredCronOffer | undefined;
    if (!stored || stored.complete !== true || !Array.isArray(stored.crons)) return { crons: [], schedulesRefused: false };
    schedulesRefused = schedulesRefused || stored.schedulesRefused === true;
    const byProject = new Map<string, CronProject>();
    for (const x of stored.crons) {
      const p = byProject.get(x.projectId) ?? { id: x.projectId, name: x.projectName, schedules: [] };
      p.schedules!.push({ path: x.path, schedule: x.schedule, timeZone: x.timeZone });
      byProject.set(x.projectId, p);
    }
    unwatchedIn(sets, c.id, [...byProject.values()], found);
  }
  return { crons: [...found.values()].slice(0, MAX_INSTALL_CRONS), schedulesRefused };
}

export async function storedUnwatchedCrons(userId: string): Promise<FoundCron[]> {
  return (await storedCronOffer(userId)).crons;
}

/** The one click: read first, then create one check-in per cron. A read failure creates nothing. A repeat adds nothing. */
export async function watchFoundCrons(actor: Actor): Promise<{ watched: number; schedulesRefused: boolean }> {
  const { crons, schedulesRefused } = await findUnwatchedCronOffer(actor.userId);
  let watched = 0;
  for (const c of crons) {
    await createJobFromBody(actor, { name: `${c.projectName} ${c.path}`.slice(0, 80), project: c.projectName, schedule: c.schedule, timeZone: c.timeZone },
      { externalRef: installCronRef(c.projectId, c.path), vercelConnectionId: c.connectionId, onInserted: (inserted) => { if (inserted) watched++; } });
  }
  // Rows this call actually inserted: a concurrent repeat says 0.
  return { watched, schedulesRefused };
}
