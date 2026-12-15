/**
 * Agent first: when a job breaks and a coding agent is listening for its project, the agent hears
 * first and the person is emailed only if it is still broken 30 minutes later. When it comes back
 * before then, nobody is emailed. With no agent listening, the person hears at once, as before.
 * On by default; each account can turn it off (API, MCP tool). Every change is audited.
 * "Listening" means an agent key read the incident inbox for that project in the last 24 hours.
 */
import { and, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { appUrl } from "@/lib/env";
import { appendAudit } from "./audit";
import { deliverToPerson } from "./alerts/person";
import { INBOX_READ } from "./agent-listening";
import { DEPLOY_SEEN } from "./commit-outcome";
import { matchesIncidentProject } from "./incidents";

export const AGENT_FIRST_ON = "agent_first.on";
export const AGENT_FIRST_OFF = "agent_first.off";
export const AGENT_FIRST_WAIT_MS = 30 * 60_000;
const LISTENING_MS = 24 * 3_600_000;

export async function agentFirstEnabled(userId: string): Promise<boolean> {
  const [last] = await getDb()
    .select({ name: schema.events.name })
    .from(schema.events)
    .where(and(eq(schema.events.userId, userId), inArray(schema.events.name, [AGENT_FIRST_ON, AGENT_FIRST_OFF])))
    .orderBy(desc(schema.events.createdAt))
    .limit(1);
  return last ? last.name === AGENT_FIRST_ON : true;
}

export async function setAgentFirst(actor: { userId: string; label: string }, on: boolean): Promise<boolean> {
  const before = await agentFirstEnabled(actor.userId);
  if (before === on) return on;
  await getDb().insert(schema.events).values({ userId: actor.userId, name: on ? AGENT_FIRST_ON : AGENT_FIRST_OFF, properties: {} });
  await appendAudit({ actor: actor.label, userId: actor.userId, action: "agent_first.set", target: "agent_first", before: { on: before }, after: { on } });
  return on;
}

/** Pure: whether any recent inbox read names this project. */
export function listensFor(readProjects: string[], project: string | null): boolean {
  return Boolean(project) && readProjects.some((p) => matchesIncidentProject(project, p));
}

/** Whether this break should go to the agent first. Quiet on failure: the person hears instead. */
export async function shouldDeferToAgent(userId: string, project: string | null, nowMs = Date.now()): Promise<boolean> {
  if (!project) return false;
  try {
    if (!(await agentFirstEnabled(userId))) return false;
    const reads = await getDb()
      .select({ properties: schema.events.properties })
      .from(schema.events)
      .where(and(eq(schema.events.userId, userId), eq(schema.events.name, INBOX_READ), gte(schema.events.createdAt, new Date(nowMs - LISTENING_MS))))
      .limit(200);
    return listensFor(reads.map((r) => r.properties.project).filter((p): p is string => typeof p === "string"), project);
  } catch (err) {
    console.warn("[agent-first] check failed, telling the person", (err as Error).message);
    return false;
  }
}

/** Pure: what to do with a held alert once its wait is over. */
export function heldOutcome(jobStatus: string | null): "email" | "resolved" {
  return jobStatus === "down" || jobStatus === "late" ? "email" : "resolved";
}

/** Pure: whether a READY production deploy of this project landed after the failure (#102). No failure time means nothing can be proven newer, so false. */
export function newerReadyProduction(project: string, failedAt: string | null, seen: { repo?: unknown; state?: unknown; at?: unknown; environment?: unknown }[]): boolean {
  const after = failedAt ? Date.parse(failedAt) : NaN;
  if (Number.isNaN(after)) return false;
  const repo = project.toLowerCase();
  return seen.some((d) => d.repo === repo && d.state === "success" && (d.environment ?? "production") === "production" &&
    typeof d.at === "string" && Date.parse(d.at) > after);
}

/**
 * Pure: whether a held deploy failure was fixed. A Vercel failure is fixed by a newer READY
 * production deploy. A GitHub Actions failure is fixed only by a later successful run of that same
 * workflow (the host names it); a Vercel deploy never closes it. No known host means not fixed.
 */
export function heldDeployFixed(host: string | null, project: string, failedAt: string | null, seen: { repo?: unknown; state?: unknown; at?: unknown; environment?: unknown; workflow?: unknown }[]): boolean {
  if (host === "Vercel") return newerReadyProduction(project, failedAt, seen);
  if (!host) return false;
  const after = failedAt ? Date.parse(failedAt) : NaN;
  if (Number.isNaN(after)) return false;
  const repo = project.toLowerCase();
  return seen.some((d) => d.repo === repo && d.workflow === host && d.state === "success" && typeof d.at === "string" && Date.parse(d.at) > after);
}

/**
 * A held production deploy failure (#102): fixed by a newer READY production deploy, record it
 * suppressed and send nothing; still broken, send it to the person as needs_you.
 */
async function escalateHeldDeploy(a: { id: string; userId: string; subject: string; payload: Record<string, unknown> }, nowMs: number): Promise<"emailed" | "resolved"> {
  const db = getDb();
  const project = typeof a.payload.project === "string" ? a.payload.project : "";
  const failedAt = typeof a.payload.at === "string" ? a.payload.at : null;
  const host = typeof a.payload.host === "string" ? a.payload.host : null;
  const seen = project ? await db.select({ properties: schema.events.properties }).from(schema.events)
    .where(and(eq(schema.events.userId, a.userId), eq(schema.events.name, DEPLOY_SEEN), sql`${schema.events.properties}->>'repo' = ${project.toLowerCase()}`))
    .orderBy(desc(schema.events.createdAt)).limit(50) : [];
  if (heldDeployFixed(host, project, failedAt, seen.map((r) => r.properties as Record<string, unknown>))) {
    await db.update(schema.alerts).set({ sentAt: null, error: null, payload: sql`${schema.alerts.payload} || ${JSON.stringify({ held: "resolved", suppressed: "needs_me" })}::jsonb` }).where(eq(schema.alerts.id, a.id));
    await appendAudit({ actor: "system:agent-first", userId: a.userId, action: "alert.resolved_by_fixer_window", target: `alert:${a.id}`, after: { kind: "deploy_failed", project } });
    return "resolved";
  }
  const text = `${typeof a.payload.text === "string" ? a.payload.text : a.subject}\nSpooky waited 30 min for a fix and ${host === "Vercel" ? "no newer production deploy is ready" : "that workflow has not run green since"}.`;
  const results = await deliverToPerson(a.userId, { subject: `${a.subject} (not fixed yet)`, text, link: new URL("/app", appUrl()).toString(), priority: "high" }, { source: "deploy_failed_escalation", project: project || null, kind: "deploy_failed", class: "needs_you" });
  const anyOk = results.some((r) => r.ok);
  await db.update(schema.alerts)
    .set({ sentAt: anyOk ? new Date(nowMs) : null, error: anyOk ? null : (results.map((r) => `${r.kind}: ${r.reason ?? "failed"}`).join("; ") || "no channel").slice(0, 200), payload: sql`${schema.alerts.payload} || ${JSON.stringify({ held: "emailed", deliveries: results })}::jsonb` })
    .where(eq(schema.alerts.id, a.id));
  await appendAudit({ actor: "system:agent-first", userId: a.userId, action: anyOk ? "alert.sent" : "alert.failed", target: `alert:${a.id}`, after: { kind: "deploy_failed", project, afterFixer: true } });
  return "emailed";
}

/**
 * Called by the watcher. Held alerts older than 30 minutes: still broken, email the person and say
 * the agent has not fixed it; fixed, close it quietly. Looks back one day so a long outage of
 * Spooky itself never sends a burst of stale alerts. Held production deploy failures (#102) ride
 * the same sweep.
 */
export async function escalateAgentAlerts(nowMs = Date.now()): Promise<{ emailed: number; resolved: number }> {
  const db = getDb();
  const held = await db
    .select({ id: schema.alerts.id, userId: schema.alerts.userId, subject: schema.alerts.subject, payload: schema.alerts.payload, createdAt: schema.alerts.createdAt })
    .from(schema.alerts)
    .where(and(isNull(schema.alerts.sentAt), sql`${schema.alerts.payload}->>'deferred' in ('agent', 'deploy')`, sql`${schema.alerts.payload}->>'held' is null`, lt(schema.alerts.createdAt, new Date(nowMs - AGENT_FIRST_WAIT_MS)), gte(schema.alerts.createdAt, new Date(nowMs - 86_400_000))))
    .limit(50);
  let emailed = 0;
  let resolved = 0;
  for (const a of held) {
    if (a.payload.deferred === "deploy") {
      if ((await escalateHeldDeploy(a, nowMs)) === "emailed") emailed += 1;
      else resolved += 1;
      continue;
    }
    const jobId = typeof a.payload.jobId === "string" ? a.payload.jobId : null;
    const [job] = jobId ? await db.select({ status: schema.checkinJobs.status, name: schema.checkinJobs.name, project: schema.checkinJobs.project }).from(schema.checkinJobs).where(eq(schema.checkinJobs.id, jobId)).limit(1) : [];
    if (heldOutcome(job?.status ?? null) === "resolved") {
      await db.update(schema.alerts).set({ payload: sql`${schema.alerts.payload} || ${JSON.stringify({ held: "resolved" })}::jsonb` }).where(eq(schema.alerts.id, a.id));
      await appendAudit({ actor: "system:agent-first", userId: a.userId, action: "alert.resolved_by_agent_window", target: `alert:${a.id}`, after: { job: job?.name ?? null } });
      resolved += 1;
      continue;
    }
    const text = `${typeof a.payload.text === "string" ? a.payload.text : a.subject}\nYour agent was told ${Math.round((nowMs - a.createdAt.getTime()) / 60_000)} min ago and it is still broken.`;
    const results = await deliverToPerson(a.userId, { subject: `${a.subject} (your agent hasn't fixed it)`, text, link: new URL("/app/jobs", appUrl()).toString(), priority: "high" }, { source: "agent_first_escalation", project: job?.project ?? null, jobId, class: "needs_you" });
    const anyOk = results.some((r) => r.ok);
    await db
      .update(schema.alerts)
      .set({ sentAt: anyOk ? new Date(nowMs) : null, error: anyOk ? null : (results.map((r) => `${r.kind}: ${r.reason ?? "failed"}`).join("; ") || "no channel").slice(0, 200), payload: sql`${schema.alerts.payload} || ${JSON.stringify({ held: "emailed", deliveries: results })}::jsonb` })
      .where(eq(schema.alerts.id, a.id));
    await appendAudit({ actor: "system:agent-first", userId: a.userId, action: anyOk ? "alert.sent" : "alert.failed", target: `alert:${a.id}`, after: { job: job?.name ?? null, afterAgent: true } });
    emailed += 1;
  }
  return { emailed, resolved };
}
