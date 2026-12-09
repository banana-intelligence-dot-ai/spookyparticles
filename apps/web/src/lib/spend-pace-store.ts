/**
 * Runs spend pace right after Vercel billing sync, with the lines that sync already read: no new
 * schedule, key or permission. A project's pace is kept on its project node and the team's own
 * charges (plan fees, seats: lines with no project) on the account node, both as
 * attributes.spend_pace, merged in so nothing else on the node is touched. Both are read back through
 * REST and MCP. A jump alerts the owning agent only, through the same GitHub fix-job path fixer_only
 * uses; nothing here emails, pushes or digests a person.
 */
import { createHash } from "node:crypto";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { appendAudit } from "@/lib/audit";
import { matchesProject } from "@/lib/alerts/channels";
import { billingUrl } from "@/lib/findings-rules";
import { pageGithub, type PageResult } from "./pager";
import { paceFindings, spendPace, type ChargeLine, type PaceFinding, type ProjectPace } from "./spend-pace";

export type FindingVerdict = "open" | "confirmed" | "dismissed";
export type StoredPace = ProjectPace & {
  name: string;
  findings: PaceFinding[];
  at: string;
  jumpAlertedDay?: string;
  /** The Vercel project id, or the team id for the team's own charges: the scope in each finding's id. */
  scopeKey?: string;
  /** The person's verdict per finding id, carried across syncs while the finding still stands. */
  statuses?: Record<string, FindingVerdict>;
};

const PROJECT_PREFIX = "vercel:project:";
const ACTOR = "system:spend-pace";
/** One of these in the audit log today, for the same project, means today's alert already went out. */
const ALERT_ACTIONS = ["spend.jump_sent_to_agent", "spend.jump_agent_unreachable"];

/** RFC 4122 UUID v5: SHA-1 of the namespace's bytes and the name, with the version and variant bits set. */
export function uuidV5(name: string, namespace: string): string {
  const h = createHash("sha1").update(Buffer.from(namespace.replace(/-/g, ""), "hex")).update(name, "utf8").digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** A fixed namespace for spend finding ids, so the same inputs always give the same UUID. */
const SPEND_FINDING_NS = "b0b25664-6a56-4b88-8380-48c420b7d21f";

/**
 * Pure: a spend finding's id, a UUID v5 of user id, scope id, kind and UTC day. Stable across syncs
 * (the status endpoint and MCP tool take it), and distinct across accounts that share a team name.
 */
export function spendFindingId(userId: string, scopeKey: string, kind: PaceFinding["kind"], day: string): string {
  return uuidV5(`${userId}:${scopeKey}:${kind}:${day}`, SPEND_FINDING_NS);
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const norm = (v: string) => v.trim().toLowerCase();

type PaceNode = { id: string; externalKey: string; name: string; attributes: Record<string, unknown> };
type GithubChannel = { id: string; kind: string; project: string | null; enabled: boolean };

/**
 * Pure: the GitHub channel that owns one Vercel project's alerts, or null. In order: a channel named
 * by the Vercel project id (prj_...), then one named by the project's own repo, then its bare name,
 * and the bare name only when no other Vercel project of this person shares it. Two teams with a
 * "site" each never get each other's alert. The team's own charges have no project and no channel.
 */
export function spendChannelFor(channels: GithubChannel[], target: { projectId: string | null; repo: string | null; name: string; nameShared: boolean }): string | null {
  if (!target.projectId) return null;
  const live = channels.filter((c): c is GithubChannel & { project: string } => c.kind === "github" && c.enabled && Boolean(c.project?.trim()));
  const byId = live.find((c) => c.project.trim() === target.projectId);
  if (byId) return byId.id;
  const repo = target.repo;
  const byRepo = repo ? live.find((c) => norm(c.project) === norm(repo)) : undefined;
  if (byRepo) return byRepo.id;
  if (target.nameShared) return null;
  // With the repo known, a channel for some other owner's repo of the same name is not this project.
  const byName = live.find((c) => norm(c.project) === norm(target.name)) ?? (repo ? undefined : live.find((c) => matchesProject(c.project, target.name)));
  return byName?.id ?? null;
}

export async function runSpendPace(userId: string, scopeId: string, lines: ChargeLine[], nowMs = Date.now(), opts: { accountNodeId?: string } = {}) {
  const db = getDb();
  const pace = spendPace(lines, nowMs);
  const today = isoDay(nowMs);
  const columns = { id: schema.nodes.id, externalKey: schema.nodes.externalKey, name: schema.nodes.name, attributes: schema.nodes.attributes };
  const projects = (await db.select(columns).from(schema.nodes).where(and(eq(schema.nodes.userId, userId), eq(schema.nodes.kind, "project"))) as PaceNode[])
    .filter((n) => n.externalKey.startsWith(PROJECT_PREFIX));
  const targets: { node: PaceNode; projectId: string | null }[] = projects
    .filter((n) => n.attributes.scope_id === scopeId)
    .map((node) => ({ node, projectId: node.externalKey.slice(PROJECT_PREFIX.length) }));
  // The team's own charges go on the account node of the connection that read this billing.
  if (opts.accountNodeId) {
    const [account] = (await db.select(columns).from(schema.nodes).where(and(eq(schema.nodes.userId, userId), eq(schema.nodes.id, opts.accountNodeId))) as PaceNode[])
      .filter((n) => n.id === opts.accountNodeId);
    if (account) targets.push({ node: account, projectId: null });
  }

  let channels: GithubChannel[] | undefined;
  const loadChannels = async () => channels ??= await db.select({ id: schema.alertChannels.id, kind: schema.alertChannels.kind, project: schema.alertChannels.project, enabled: schema.alertChannels.enabled })
    .from(schema.alertChannels).where(and(eq(schema.alertChannels.userId, userId), eq(schema.alertChannels.kind, "github"), eq(schema.alertChannels.enabled, true)));
  const dayStart = new Date(Date.parse(`${today}T00:00:00Z`));
  let sent: { action: string; target: string; createdAt: Date }[] | undefined;
  // The audit log is the record no sync rewrites; the node's jumpAlertedDay is the fast path.
  const sentToday = async (target: string) => {
    sent ??= await db.select({ action: schema.auditLog.action, target: schema.auditLog.target, createdAt: schema.auditLog.createdAt }).from(schema.auditLog)
      .where(and(eq(schema.auditLog.userId, userId), inArray(schema.auditLog.action, ALERT_ACTIONS), gte(schema.auditLog.createdAt, dayStart)));
    return sent.some((r) => ALERT_ACTIONS.includes(r.action) && r.target === target && !(r.createdAt instanceof Date && r.createdAt < dayStart));
  };

  let alerted = 0;
  for (const { node, projectId } of targets) {
    const p = pace.projects.find((x) => x.projectId === projectId);
    const prior = node.attributes.spend_pace as Partial<StoredPace> | null | undefined;
    if (!p) { if (prior) await save(userId, node.id, null); continue; }
    // No budget is set anywhere in the spend model today, so the share rule is skipped, not invented.
    const findings = paceFindings(p, { name: node.name });
    const alert = findings.find((f) => f.kind === "spend_jump" || f.kind === "spend_new");
    // Vercel project ids are unique; the team's own charges are keyed by their account node, since a
    // scoped token's account id ("scoped") is not.
    const target = `spend:${projectId ?? `team:${node.id}`}`;
    // The scope in alert keys and finding ids: the project id, or the team id (a scoped token's own account node otherwise).
    const scopeKey = projectId ?? (scopeId === "scoped" ? `scoped:${node.id}` : scopeId);
    let jumpAlertedDay = prior?.jumpAlertedDay;
    let claim: { id: string } | undefined;
    if (alert && jumpAlertedDay !== today && !(await sentToday(target))) {
      jumpAlertedDay = today;
      // Claim the day first, as expiration alerts do: of two syncs racing here, only the one whose insert
      // returns a row pages. The unique (userId, key) index is the lock.
      [claim] = await db.insert(schema.alerts).values({ userId, kind: "spend_pace", key: `spend_pace:${scopeKey}:${today}`, channel: "channels", to: "github", subject: alert.title.slice(0, 200), payload: { nodeId: node.id, projectId, kind: alert.kind, day: p.day } })
        .onConflictDoNothing({ target: [schema.alerts.userId, schema.alerts.key] }).returning({ id: schema.alerts.id });
    }
    if (alert && claim) {
      alerted++;
      let r: PageResult;
      const repo = typeof node.attributes.repo === "string" ? node.attributes.repo : null;
      try {
        const nameShared = projects.some((n) => n.id !== node.id && norm(n.name) === norm(node.name));
        const channelId = spendChannelFor(await loadChannels(), { projectId, repo, name: node.name, nameShared });
        r = await pageGithub(userId, { id: target, name: alert.title, project: projectId ? (repo ?? node.name) : null, channelId }, `${alert.title}. ${alert.action}`, ACTOR);
      } catch (err) {
        console.error("[spend-pace] agent alert failed", (err as Error).message);
        r = { ok: false, reason: "Alert failed." };
      }
      await db.update(schema.alerts).set({ sentAt: r.ok ? new Date(nowMs) : null, error: r.ok ? null : (r.reason ?? "Alert failed.").slice(0, 200) }).where(eq(schema.alerts.id, claim.id));
      await appendAudit({ actor: ACTOR, userId, action: r.ok ? ALERT_ACTIONS[0] : ALERT_ACTIONS[1], target, after: { nodeId: node.id, kind: alert.kind, day: p.day, lastDayCents: p.lastDayCents, avg7Cents: p.avg7Cents, ...(r.ok ? {} : { reason: r.reason ?? null }) } });
    }
    // Verdicts are kept as the row holds them when this write lands (never the copy read above), so a
    // dismissal made during the sync survives. Ids include the day: a verdict for a finding that no
    // longer stands is ignored on read, and a new day starts open.
    await saveFromSync(userId, node.id, { ...p, name: node.name, findings, at: new Date(nowMs).toISOString(), scopeKey, ...(jumpAlertedDay ? { jumpAlertedDay } : {}) });
  }
  return { scope: pace.scope, projects: targets.length, alerted };
}

async function save(userId: string, nodeId: string, value: StoredPace | null) {
  await getDb().update(schema.nodes).set({ attributes: sql`${schema.nodes.attributes} || ${JSON.stringify({ spend_pace: value })}::jsonb` })
    .where(and(eq(schema.nodes.userId, userId), eq(schema.nodes.id, nodeId)));
}

/**
 * The sync's write: the new pace, with spend_pace.statuses taken from the row at write time inside the
 * same UPDATE (no read before it), so a verdict saved while the sync ran is never overwritten.
 */
async function saveFromSync(userId: string, nodeId: string, value: Omit<StoredPace, "statuses">) {
  const attrs = schema.nodes.attributes;
  await getDb().update(schema.nodes).set({ attributes: sql`${attrs} || jsonb_build_object('spend_pace', ${JSON.stringify(value)}::jsonb || jsonb_strip_nulls(jsonb_build_object('statuses', ${attrs}->'spend_pace'->'statuses')))` })
    .where(and(eq(schema.nodes.userId, userId), eq(schema.nodes.id, nodeId)));
}

/** Pure: one stored spend finding in the same shape as every other finding (GET /api/v1/findings, the dashboard, MCP). */
export function publicSpendFinding(f: PaceFinding, s: StoredPace, nodeId: string, repo: string | null, userId: string) {
  const scope = f.projectId ? "project" as const : "team" as const;
  const id = spendFindingId(userId, s.scopeKey ?? f.projectId ?? `node:${nodeId}`, f.kind, s.day);
  return {
    id,
    kind: f.kind,
    title: f.title,
    action: f.action,
    amountCents: f.amountCents,
    currency: "USD",
    confidence: 1,
    status: (s.statuses?.[id] ?? "open") as FindingVerdict,
    actionUrl: billingUrl("vercel"),
    scope,
    evidence: {
      inbox: null,
      subjects: [] as string[],
      receiptIds: [] as string[],
      repo,
      lastActivityAt: null,
      scope,
      projectId: f.projectId,
      project: s.name,
      day: s.day,
      monthToDateCents: s.monthToDateCents,
      lastDayCents: s.lastDayCents,
      avg7Cents: s.avg7Cents,
      projectionCents: s.projectionCents,
      projectionBasis: s.projectionBasis ?? "month_to_date",
      topLine: s.topLine ?? null,
    },
    nodeIds: [nodeId],
    computedAt: s.at,
    updatedAt: s.at,
  };
}

/** Spend findings for a user, from project nodes and (for the team's own charges) account nodes. */
export async function listSpendFindings(userId: string) {
  const nodes = await getDb().select({ id: schema.nodes.id, attributes: schema.nodes.attributes }).from(schema.nodes)
    .where(and(eq(schema.nodes.userId, userId), inArray(schema.nodes.kind, ["project", "provider_account"])));
  return nodes.flatMap((n) => {
    const s = n.attributes.spend_pace as StoredPace | null | undefined;
    const repo = typeof n.attributes.repo === "string" ? n.attributes.repo : null;
    return (s?.findings ?? []).map((f) => publicSpendFinding(f, s!, n.id, repo, userId));
  });
}

/**
 * The person's verdict on a spend finding, kept on the node beside its pace (merged in, like the pace
 * itself). Null when no spend finding of this user has the id. Shared by the status endpoint and MCP
 * through setFindingStatus; the caller audits.
 */
export async function setSpendFindingStatus(userId: string, id: string, status: FindingVerdict) {
  const nodes = await getDb().select({ id: schema.nodes.id, attributes: schema.nodes.attributes }).from(schema.nodes)
    .where(and(eq(schema.nodes.userId, userId), inArray(schema.nodes.kind, ["project", "provider_account"])));
  for (const n of nodes) {
    const s = n.attributes.spend_pace as StoredPace | null | undefined;
    const repo = typeof n.attributes.repo === "string" ? n.attributes.repo : null;
    const found = (s?.findings ?? []).map((f) => publicSpendFinding(f, s!, n.id, repo, userId)).find((f) => f.id === id);
    if (!s || !found) continue;
    const before = found.status;
    await save(userId, n.id, { ...s, statuses: { ...s.statuses, [id]: status } });
    return { before, finding: { ...found, status } };
  }
  return null;
}
