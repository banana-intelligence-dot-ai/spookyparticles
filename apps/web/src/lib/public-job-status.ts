import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Actor } from "./actor";
import { appendAudit } from "./audit";
import { checkinStatus, type JobStatus } from "./checkins";
import { randomToken } from "./crypto";

const ORIGIN = "https://spookyparticles.com";
const PUBLIC_SLUG = /^[A-Za-z0-9_-]{16,64}$/;

export type PublicJobStatus = "up" | "late" | "down" | "paused" | "unknown";
export type OwnerPublicStatus = {
  on: boolean;
  badgeUrl: string | null;
  statusPageUrl: string | null;
  markdown: string | null;
};
export type PublicJob = { name: string; status: PublicJobStatus; lastCheckIn: string | null };
type OwnerJob = { id: string; userId: string; enabled: boolean | null; slug: string | null };

export type PublicStatusStore = {
  ownerJob(userId: string, id: string): Promise<OwnerJob | null>;
  pageForUser(userId: string): Promise<{ userId: string; slug: string } | null>;
  reservePage(userId: string, slug: string): Promise<{ userId: string; slug: string }>;
  setJob(userId: string, id: string, values: { enabled?: boolean; slug?: string }): Promise<OwnerJob | null>;
};

const ownerSelection = {
  id: schema.checkinJobs.id,
  userId: schema.checkinJobs.userId,
  enabled: schema.checkinJobs.publicStatusEnabled,
  slug: schema.checkinJobs.publicStatusSlug,
};

const drizzleStore: PublicStatusStore = {
  async ownerJob(userId, id) {
    const [job] = await getDb().select(ownerSelection).from(schema.checkinJobs)
      .where(and(eq(schema.checkinJobs.userId, userId), eq(schema.checkinJobs.id, id))).limit(1);
    return job ?? null;
  },
  async pageForUser(userId) {
    const [page] = await getDb().select({ userId: schema.publicStatusPages.userId, slug: schema.publicStatusPages.slug })
      .from(schema.publicStatusPages).where(eq(schema.publicStatusPages.userId, userId)).limit(1);
    return page ?? null;
  },
  async reservePage(userId, slug) {
    const [made] = await getDb().insert(schema.publicStatusPages).values({ userId, slug }).onConflictDoNothing({ target: schema.publicStatusPages.userId }).returning({ userId: schema.publicStatusPages.userId, slug: schema.publicStatusPages.slug });
    if (made) return made;
    const page = await this.pageForUser(userId);
    if (!page) throw new Error("public status page reservation failed");
    return page;
  },
  async setJob(userId, id, values) {
    const [job] = await getDb().update(schema.checkinJobs).set({
      ...(values.enabled !== undefined ? { publicStatusEnabled: values.enabled } : {}),
      ...(values.slug !== undefined ? { publicStatusSlug: sql`coalesce(${schema.checkinJobs.publicStatusSlug}, ${values.slug})` } : {}),
      updatedAt: new Date(),
    }).where(and(eq(schema.checkinJobs.userId, userId), eq(schema.checkinJobs.id, id))).returning(ownerSelection);
    return job ?? null;
  },
};

export function mapPublicJobStatus(status: JobStatus): PublicJobStatus {
  return status === "up" || status === "late" || status === "down" || status === "paused" ? status : "unknown";
}

export function ownerPublicStatus(input: { enabled: boolean | null; badgeSlug: string | null; pageSlug: string | null }): OwnerPublicStatus {
  if (input.enabled !== true || !input.badgeSlug || !input.pageSlug) {
    return { on: false, badgeUrl: null, statusPageUrl: null, markdown: null };
  }
  const badgeUrl = `${ORIGIN}/b/${input.badgeSlug}.svg`;
  const statusPageUrl = `${ORIGIN}/s/${input.pageSlug}`;
  return {
    on: true,
    badgeUrl,
    statusPageUrl,
    markdown: `[![spooky is watching](${badgeUrl})](${statusPageUrl})\nThis repo is haunted by [Spooky](${ORIGIN}) 👻. If a job dies, the ghost knows.`,
  };
}

type ChangeDeps = {
  store?: PublicStatusStore;
  makeSlug?: () => string;
  audit?: typeof appendAudit;
};

/** The owner write shared by REST, MCP, and the web app. */
export async function setJobPublicStatus(actor: Pick<Actor, "userId" | "label">, id: string, on: boolean, deps: ChangeDeps = {}): Promise<OwnerPublicStatus | null> {
  const store = deps.store ?? drizzleStore;
  const makeSlug = deps.makeSlug ?? (() => randomToken(18));
  const audit = deps.audit ?? appendAudit;
  const current = await store.ownerJob(actor.userId, id);
  if (!current) return null;

  const badgeSlug = current.slug ?? (on ? makeSlug() : null);
  let page = on ? await store.pageForUser(actor.userId) : null;
  if (on && !page) page = await store.reservePage(actor.userId, makeSlug());
  const changed = current.enabled !== on || (on && current.slug !== badgeSlug);
  const saved = changed
    ? await store.setJob(actor.userId, id, { enabled: on, ...(badgeSlug ? { slug: badgeSlug } : {}) })
    : current;
  if (!saved) return null;
  if (current.enabled !== on) {
    await audit({ actor: actor.label, userId: actor.userId, action: "checkin.public_status_set", target: `checkin:${id}`, before: { on: current.enabled === true }, after: { on } });
  }
  return ownerPublicStatus({ enabled: saved.enabled, badgeSlug: saved.slug, pageSlug: page?.slug ?? null });
}

export async function getJobPublicStatus(userId: string, id: string): Promise<OwnerPublicStatus | null> {
  const job = await drizzleStore.ownerJob(userId, id);
  if (!job) return null;
  const page = job.enabled === true ? await drizzleStore.pageForUser(userId) : null;
  return ownerPublicStatus({ enabled: job.enabled, badgeSlug: job.slug, pageSlug: page?.slug ?? null });
}

const publicJobSelection = {
  name: schema.checkinJobs.name,
  status: schema.checkinJobs.status,
  lastPingAt: schema.checkinJobs.lastPingAt,
  createdAt: schema.checkinJobs.createdAt,
  periodMinutes: schema.checkinJobs.periodMinutes,
  graceMinutes: schema.checkinJobs.graceMinutes,
  schedule: schema.checkinJobs.schedule,
  timeZone: schema.checkinJobs.timeZone,
  source: schema.checkinJobs.source,
  pausedUntil: schema.checkinJobs.pausedUntil,
  evidenceState: schema.checkinJobs.evidenceState,
};

function toPublicJob(row: typeof schema.checkinJobs.$inferSelect, nowMs = Date.now()): PublicJob {
  return {
    name: row.name,
    status: mapPublicJobStatus(checkinStatus(row, nowMs)),
    lastCheckIn: row.lastPingAt?.toISOString() ?? null,
  };
}

export function isPublicStatusSlug(slug: string): boolean {
  return PUBLIC_SLUG.test(slug);
}

function publicStatusPagePredicate(slug: string) {
  return and(
    eq(schema.publicStatusPages.slug, slug),
    eq(schema.checkinJobs.publicStatusEnabled, true),
    ne(schema.checkinJobs.status, "retired"),
  );
}

/** Anonymous badge lookup. The selection cannot fetch a token, identity, project, owner, or note. */
export async function publicBadgeJob(slug: string, nowMs = Date.now()): Promise<PublicJob | null> {
  if (!isPublicStatusSlug(slug)) return null;
  const [job] = await getDb().select(publicJobSelection).from(schema.checkinJobs)
    .where(and(eq(schema.checkinJobs.publicStatusSlug, slug), eq(schema.checkinJobs.publicStatusEnabled, true), ne(schema.checkinJobs.status, "retired"))).limit(1);
  return job ? toPublicJob(job as typeof schema.checkinJobs.$inferSelect, nowMs) : null;
}

/** Cheap anonymous existence check for resolving a page before its status details stream. */
export async function publicStatusPageExists(slug: string): Promise<boolean> {
  if (!isPublicStatusSlug(slug)) return false;
  const [job] = await getDb().select({ id: schema.checkinJobs.id }).from(schema.publicStatusPages)
    .innerJoin(schema.checkinJobs, eq(schema.checkinJobs.userId, schema.publicStatusPages.userId))
    .where(publicStatusPagePredicate(slug)).limit(1);
  return Boolean(job);
}

/** Anonymous page lookup. No identity table participates, and only display fields are selected. */
export async function publicStatusPage(slug: string, nowMs = Date.now()): Promise<PublicJob[] | null> {
  if (!isPublicStatusSlug(slug)) return null;
  const rows = await getDb().select(publicJobSelection).from(schema.publicStatusPages)
    .innerJoin(schema.checkinJobs, eq(schema.checkinJobs.userId, schema.publicStatusPages.userId))
    .where(publicStatusPagePredicate(slug))
    .orderBy(asc(schema.checkinJobs.name));
  return rows.length ? rows.map((row) => toPublicJob(row as typeof schema.checkinJobs.$inferSelect, nowMs)) : null;
}
