/**
 * A check-in may name one fallback GitHub Actions workflow. When the check-in misses a window past its
 * grace, Spooky starts that workflow once for the window, through the account's own GitHub installation
 * (the same dispatch the fix job uses, no extra permission). Nothing here may stop the normal alert.
 */
import { and, asc, eq, gt, gte, isNotNull, like, lt, lte, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { appendAudit } from "@/lib/audit";
import { getAuth } from "@/lib/auth";
import { dispatchWorkflow, listDispatchRuns, readRunById } from "@/lib/github-dispatch";
import { locateRepo } from "@/lib/github-refresh";

export type Fallback = { repo: string; workflow: string; ref: string; inputs?: Record<string, string>; maxPerDay?: number };
/** What is stored: the three fields plus who set them, for the audit row. The API never returns configuredBy. */
export type StoredFallback = Fallback & { configuredBy?: string };

const REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const WORKFLOW_RE = /^[A-Za-z0-9._-]+\.ya?ml$/;
/** Spooky adds this input itself, so a workflow can tell a fallback run from a normal one. */
export const RESERVED_INPUT = "spooky_fallback";
const MAX_USER_INPUTS = 9;
const INPUT_KEY = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const REF_CHARS = /^[A-Za-z0-9._/-]+$/;

/** A git ref name within what Spooky accepts: plain characters only, and none of git's forbidden shapes. */
export function validRef(ref: string): boolean {
  if (ref.length < 1 || ref.length > 200 || !REF_CHARS.test(ref)) return false;
  if (ref.includes("..") || ref.includes("//") || ref.startsWith("/") || ref.endsWith("/") || ref.endsWith(".") || ref.endsWith(".lock") || ref.startsWith("-")) return false;
  return ref.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

/** A bad fallback.maxPerDay. The API answers 422 for it; over MCP it is the tool error. */
export class FallbackLimitError extends Error {}
export const MAX_PER_DAY_MESSAGE = "fallback.maxPerDay must be 1, 2 or 3";

/** The one validator for fallback.maxPerDay, used by the API and MCP alike: undefined, or an integer from 1 to 3. */
export function cleanMaxPerDay(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > CAP_PER_JOB_DAY) throw new FallbackLimitError(MAX_PER_DAY_MESSAGE);
  return value;
}

/** The per-job daily cap in force: a job can lower it, never raise it. A stored value outside 1..3 (a direct write) is clamped. */
export function effectiveJobCap(maxPerDay: unknown): number {
  return typeof maxPerDay === "number" && Number.isFinite(maxPerDay) ? Math.min(CAP_PER_JOB_DAY, Math.max(1, Math.floor(maxPerDay))) : CAP_PER_JOB_DAY;
}

/** The fallback from an API or form body, or null to clear it. Throws a one-line message for a bad value. */
export function cleanFallback(value: unknown): Fallback | null {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("fallback: {repo, workflow, ref} or null");
  const v = value as Record<string, unknown>;
  const extra = Object.keys(v).filter((k) => k !== "repo" && k !== "workflow" && k !== "ref" && k !== "inputs" && k !== "maxPerDay");
  if (extra.length) throw new Error(`fallback: unknown field ${extra[0].slice(0, 40)}`);
  const repo = typeof v.repo === "string" ? v.repo.trim() : "";
  const workflow = typeof v.workflow === "string" ? v.workflow.trim() : "";
  const ref = typeof v.ref === "string" ? v.ref.trim() : "";
  if (!REPO_RE.test(repo) || repo.length > 140 || repo.includes("..")) throw new Error("fallback.repo: owner/name");
  if (!WORKFLOW_RE.test(workflow) || workflow.length > 100 || workflow.includes("..")) throw new Error("fallback.workflow: a file name like backup.yml, no slashes");
  if (!validRef(ref)) throw new Error("fallback.ref: a branch or tag name, up to 200 characters");
  const maxPerDay = cleanMaxPerDay(v.maxPerDay);
  const cap = maxPerDay === undefined ? {} : { maxPerDay };
  if (v.inputs === undefined || v.inputs === null) return { repo, workflow, ref, ...cap };
  if (typeof v.inputs !== "object" || Array.isArray(v.inputs)) throw new Error("fallback.inputs: an object of string values");
  const entries = Object.entries(v.inputs as Record<string, unknown>);
  if (entries.length > MAX_USER_INPUTS) throw new Error(`fallback.inputs: at most ${MAX_USER_INPUTS} (Spooky adds ${RESERVED_INPUT}, GitHub allows 10)`);
  const inputs: Record<string, string> = {};
  for (const [key, val] of entries) {
    if (key === RESERVED_INPUT) throw new Error(`fallback.inputs: ${RESERVED_INPUT} is set by Spooky`);
    if (!INPUT_KEY.test(key)) throw new Error(`fallback.inputs: bad name ${key.slice(0, 40)}`);
    if (typeof val !== "string") throw new Error(`fallback.inputs.${key}: must be a string`);
    // eslint-disable-next-line no-control-regex
    if (val.length > 256 || /[\u0000-\u001f\u007f]/.test(val)) throw new Error(`fallback.inputs.${key}: up to 256 characters, no control characters`);
    inputs[key] = val;
  }
  return entries.length ? { repo, workflow, ref, inputs, ...cap } : { repo, workflow, ref, ...cap };
}

/** The configuring person's own GitHub token from their linked sign-in account. Null when none. Never the App's token. */
export async function userGithubToken(userId: string): Promise<string | null> {
  const [row] = await getDb().select({ id: schema.account.id }).from(schema.account).where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, "github"))).limit(1);
  if (!row) return null;
  try {
    const t = await getAuth().api.getAccessToken({ body: { accountId: row.id, userId } });
    return t?.accessToken || null;
  } catch {
    return null;
  }
}

export const LINK_GITHUB = "Link your GitHub account to set a fallback";

/**
 * Save-time check. The repo must be one of this account's own connected repos (tenant isolation is by
 * account), and the person setting it must have push access, read with their own GitHub token.
 */
export async function fallbackRepoProblem(userId: string, fb: Fallback): Promise<string | null> {
  const found = await locateRepo(userId, fb.repo);
  if (!found) return `fallback.repo: ${fb.repo} is not a repo in your connected GitHub installation. Connect it first.`;
  const token = await userGithubToken(userId);
  if (!token) return LINK_GITHUB;
  const [owner, name] = fb.repo.split("/");
  try {
    const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "spooky-particles" }, redirect: "error", signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return `fallback.repo: your GitHub account can't see ${fb.repo}`;
    const data = await res.json() as { permissions?: { push?: unknown } };
    return data.permissions?.push === true ? null : `fallback.repo: your GitHub account needs push access to ${fb.repo}`;
  } catch {
    return `fallback.repo: could not check your access to ${fb.repo} on GitHub. Try again.`;
  }
}

export const LINE_NO_PERMISSION = "Can't start fallback: grant Actions write";
const startedLine = (fb: Fallback) => `Fallback started: ${fb.workflow} on ${fb.repo}`;
const failedStartLine = (reason: string) => `Fallback failed to start: ${reason.replace(/\s+/g, " ").slice(0, 100)}`;

/** Put a line on the incident (the alert row) for one window. Quiet: a miss here never matters. */
export async function markIncident(userId: string, jobId: string, windowMs: number, line: string): Promise<void> {
  try {
    const key = `job_quiet:${jobId}:%:${new Date(windowMs).toISOString().slice(0, 16)}`;
    await getDb().update(schema.alerts).set({ payload: sql`${schema.alerts.payload} || ${JSON.stringify({ fallback: line })}::jsonb` }).where(and(eq(schema.alerts.userId, userId), like(schema.alerts.key, key)));
  } catch (err) {
    console.error("[fallback] incident line not saved", (err as Error).message.slice(0, 120));
  }
}

type FallbackJob = { id: string; userId: string; fallback: StoredFallback | null };

/** At most this many dispatches per job in a rolling day, and per account in a rolling hour. */
export const CAP_PER_JOB_DAY = 3;
export const CAP_PER_ACCOUNT_HOUR = 20;
export const DISPATCH_TIMEOUT_MS = 10_000;
export const LINE_SKIPPED = "Fallback skipped: limit reached";
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

export function timeLimit<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), ms); });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Called once per missed window, after the grace has passed. The insert is the guard: the unique
 * (job, window) index lets one caller through, so three evaluations, a recovery and a second miss in
 * the same window, or two racing sweeps all dispatch once. Caps stop a fast job from firing all day.
 * Returns the incident line, or null when there is no fallback or this window was already handled.
 */
export async function startFallback(job: FallbackJob, windowMs: number, nowMs = Date.now(), clock: () => number = Date.now): Promise<string | null> {
  const fb = job.fallback;
  if (!fb) return null;
  const db = getDb();
  const window = new Date(windowMs);
  const jobCap = effectiveJobCap(fb.maxPerDay);
  const attempt = { configuredBy: fb.configuredBy ?? null, repo: fb.repo, workflow: fb.workflow, ref: fb.ref, window: window.toISOString(), cap: jobCap };
  const [claim] = await db.insert(schema.checkinFallbacks).values({ userId: job.userId, jobId: job.id, windowStart: window, repo: fb.repo, workflow: fb.workflow, ref: fb.ref, createdAt: new Date(nowMs) })
    .onConflictDoNothing({ target: [schema.checkinFallbacks.jobId, schema.checkinFallbacks.windowStart] }).returning({ id: schema.checkinFallbacks.id });
  if (!claim) return null;
  // Counted after the claim, so this row is in the count and two racing sweeps cannot both slip under the cap.
  const day = new Date(nowMs - DAY).toISOString();
  const hour = new Date(nowMs - HOUR).toISOString();
  const [counts] = await db.select({
    job: sql<number>`count(*) filter (where ${schema.checkinFallbacks.jobId} = ${job.id} and ${schema.checkinFallbacks.createdAt} > ${day}::timestamptz)`,
    account: sql<number>`count(*) filter (where ${schema.checkinFallbacks.createdAt} > ${hour}::timestamptz)`,
  }).from(schema.checkinFallbacks).where(and(eq(schema.checkinFallbacks.userId, job.userId), ne(schema.checkinFallbacks.status, "skipped"), gt(schema.checkinFallbacks.createdAt, new Date(nowMs - DAY))));
  if (Number(counts?.job ?? 0) > jobCap || Number(counts?.account ?? 0) > CAP_PER_ACCOUNT_HOUR) {
    // One audit entry per job per UTC day: the skipped rows and the incident line still say it every window.
    const dayStart = new Date(Math.floor(nowMs / DAY) * DAY);
    const [already] = await db.select({ id: schema.checkinFallbacks.id }).from(schema.checkinFallbacks)
      .where(and(eq(schema.checkinFallbacks.jobId, job.id), eq(schema.checkinFallbacks.status, "skipped"), gte(schema.checkinFallbacks.createdAt, dayStart))).limit(1);
    await db.update(schema.checkinFallbacks).set({ status: "skipped", line: LINE_SKIPPED }).where(eq(schema.checkinFallbacks.id, claim.id));
    if (!already) await appendAudit({ actor: "system:checkins", userId: job.userId, action: "checkin.fallback_skipped", target: `checkin:${job.id}`, after: { ...attempt, result: "limit_reached" } });
    return LINE_SKIPPED;
  }
  // The dispatch time is read from the real clock and written before the POST, never taken from the sweep's clock:
  // the read-back claims the oldest run created at or after it, so it must not be earlier than the dispatch.
  await db.update(schema.checkinFallbacks).set({ startedAt: new Date(clock()) }).where(eq(schema.checkinFallbacks.id, claim.id));
  let status: "started" | "no_permission" | "failed";
  let line: string;
  try {
    const result = await timeLimit(dispatchWorkflow(job.userId, fb.repo, fb.workflow, { ...(fb.inputs ?? {}), [RESERVED_INPUT]: "true" }, fb.ref), DISPATCH_TIMEOUT_MS);
    if (result.ok) { status = "started"; line = startedLine(fb); }
    else if (result.forbidden) { status = "no_permission"; line = LINE_NO_PERMISSION; }
    else { status = "failed"; line = failedStartLine(result.reason ?? "request failed"); }
  } catch (err) {
    status = "failed";
    line = failedStartLine((err as Error).message === "timed out" ? "timed out" : "GitHub request failed.");
  }
  await db.update(schema.checkinFallbacks).set({ status, line }).where(eq(schema.checkinFallbacks.id, claim.id));
  await appendAudit({ actor: "system:checkins", userId: job.userId, action: "checkin.fallback_dispatch", target: `checkin:${job.id}`, after: { ...attempt, result: status } });
  return line;
}

const STUCK_PENDING_MS = 10 * 60_000;

/**
 * Watch pass for fallback rows.
 * 1. A row stuck pending (the process died after the claim) becomes failed.
 * 2. A started row with no result after a day gets the final line "Fallback result unknown".
 * 3. Each started row claims the oldest unclaimed workflow_dispatch run created at or after its own
 *    dispatch time, then reads that run's result. A manual run in between is never claimed by a
 *    row that dispatched before it, because that row's own run is older.
 */
export async function sweepFallbackResults(nowMs = Date.now()): Promise<{ checked: number; finished: number }> {
  const db = getDb();
  const returning = { id: schema.checkinFallbacks.id, userId: schema.checkinFallbacks.userId, jobId: schema.checkinFallbacks.jobId, windowStart: schema.checkinFallbacks.windowStart, repo: schema.checkinFallbacks.repo, workflow: schema.checkinFallbacks.workflow };
  const stuck = await db.update(schema.checkinFallbacks).set({ status: "failed", line: failedStartLine("timed out"), checkedAt: new Date(nowMs) })
    .where(and(eq(schema.checkinFallbacks.status, "pending"), lt(schema.checkinFallbacks.createdAt, new Date(nowMs - STUCK_PENDING_MS)))).returning(returning);
  for (const r of stuck) {
    await appendAudit({ actor: "system:checkins", userId: r.userId, action: "checkin.fallback_stuck", target: `checkin:${r.jobId}`, after: { repo: r.repo, workflow: r.workflow, window: r.windowStart.toISOString(), result: "failed" } });
    await markIncident(r.userId, r.jobId, r.windowStart.getTime(), failedStartLine("timed out"));
  }
  const old = await db.update(schema.checkinFallbacks).set({ status: "unknown", line: "Fallback result unknown", checkedAt: new Date(nowMs) })
    .where(and(eq(schema.checkinFallbacks.status, "started"), lte(schema.checkinFallbacks.startedAt, new Date(nowMs - DAY)))).returning(returning);
  for (const r of old) {
    await appendAudit({ actor: "system:checkins", userId: r.userId, action: "checkin.fallback_unknown", target: `checkin:${r.jobId}`, after: { repo: r.repo, workflow: r.workflow, window: r.windowStart.toISOString(), result: "unknown" } });
    await markIncident(r.userId, r.jobId, r.windowStart.getTime(), "Fallback result unknown");
  }
  const rows = await db.select().from(schema.checkinFallbacks)
    .where(and(eq(schema.checkinFallbacks.status, "started"), gt(schema.checkinFallbacks.startedAt, new Date(nowMs - DAY)))).orderBy(asc(schema.checkinFallbacks.startedAt)).limit(50);
  const claimedRows = await db.select({ runId: schema.checkinFallbacks.runId }).from(schema.checkinFallbacks).where(and(isNotNull(schema.checkinFallbacks.runId), gt(schema.checkinFallbacks.createdAt, new Date(nowMs - 7 * DAY))));
  const claimed = new Set(claimedRows.map((r) => r.runId).filter((id): id is string => Boolean(id)));
  let finished = 0;
  for (const row of rows) {
    let info = row.runId ? await readRunById(row.userId, row.repo, row.runId) : null;
    if (!row.runId) {
      const runs = await listDispatchRuns(row.userId, row.repo, row.workflow, row.ref, row.startedAt?.getTime() ?? nowMs);
      const mine = runs?.find((r) => !claimed.has(r.id));
      if (!mine) continue;
      claimed.add(mine.id);
      try {
        await db.update(schema.checkinFallbacks).set({ runId: mine.id }).where(eq(schema.checkinFallbacks.id, row.id));
      } catch {
        // The unique run index: another row took it first. Try again next pass.
        continue;
      }
      info = mine;
    }
    if (!info || info.state === "running") continue;
    const line = info.state === "success" ? "Fallback succeeded" : "Fallback failed";
    await db.update(schema.checkinFallbacks).set({ status: info.state === "success" ? "succeeded" : "run_failed", line, checkedAt: new Date(nowMs) }).where(eq(schema.checkinFallbacks.id, row.id));
    await markIncident(row.userId, row.jobId, row.windowStart.getTime(), line);
    finished += 1;
  }
  return { checked: rows.length, finished };
}
