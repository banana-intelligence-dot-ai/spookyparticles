/**
 * B21b v2: will GitHub accept Spooky's fallback dispatch for this workflow? Two outside reads, each with
 * the token that can make it:
 *   1. GET /repos/{repo}/actions/workflows/{file}: the installation token (the Spooky GitHub App's
 *      Actions permission). Says whether the workflow exists and is active.
 *   2. GET /repos/{repo}/contents/.github/workflows/{file}?ref=: the saver's own linked GitHub token
 *      (the App has no Contents permission). Best effort: a 403, 404 or timeout is not a problem, and leaves `file` out.
 * A save is never refused by this check while FALLBACK_CHECK_MODE is "log": one audit row records what it
 * would have said, and a workflow GitHub reports as disabled adds a warning to the response.
 * The daily sweep re-reads the Actions state of every saved fallback and raises one incident per job per day.
 */
import { and, inArray, isNotNull, like } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Actor } from "@/lib/actor";
import { appendAudit } from "@/lib/audit";
import { notifyJob } from "@/lib/checkins";
import { timeLimit, userGithubToken, type Fallback, type StoredFallback } from "@/lib/fallback";
import { workflowDispatchIssues } from "@/lib/fallback-workflow";
import { readWorkflowState, type WorkflowState } from "@/lib/github-dispatch";

/** "log": record only, never refuse. "block": refuse a save the check says GitHub would not accept. Block since B27 (Dec 15): 20 audit rows over Dec 10 to 11, 0 false refusals. */
export const FALLBACK_CHECK_MODE: "log" | "block" = "block";
export const FILE_READ_TIMEOUT_MS = 8_000;
/** The states GitHub gives a workflow someone turned off. */
export const DISABLED_STATES = ["disabled_manually", "disabled_inactivity", "disabled_fork"] as const;

export type FallbackCheck = {
  repo: string;
  workflow: string;
  ref: string;
  /** "active" | "not_found" | "not_installed" | "inactive:<state>" | "error" */
  actions: string;
  /** "ok" or the first problem's code. Absent when the file could not be read. */
  file?: string;
  wouldRefuse: boolean;
  /** What a refusal would say. Not stored in the audit row. */
  messages: string[];
};

/** The saver's own token reads the file. Null (unreadable) on anything but a 200 with a plain file. */
async function readWorkflowFile(userId: string, fb: Fallback): Promise<string | null> {
  try {
    const token = await userGithubToken(userId);
    if (!token) return null;
    const [owner, name] = fb.repo.split("/");
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/.github/workflows/${encodeURIComponent(fb.workflow)}?ref=${encodeURIComponent(fb.ref)}`;
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "spooky-particles" };
    const res = await timeLimit(fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(FILE_READ_TIMEOUT_MS) }), FILE_READ_TIMEOUT_MS);
    if (res.status !== 200) return null;
    const data = await timeLimit(res.json(), FILE_READ_TIMEOUT_MS) as { type?: string; encoding?: string; content?: string };
    if (data.type !== "file" || data.encoding !== "base64" || typeof data.content !== "string") return null;
    return Buffer.from(data.content, "base64").toString("utf8");
  } catch {
    return null;
  }
}

/** Never throws, never refuses. Run before the save so block mode could use it; recorded after the save, when the job id exists. */
export async function runFallbackCheck(userId: string, fb: Fallback): Promise<FallbackCheck> {
  const base = { repo: fb.repo, workflow: fb.workflow, ref: fb.ref };
  try {
    const [state, text] = await Promise.all([readWorkflowState(userId, fb.repo, fb.workflow), readWorkflowFile(userId, fb)]);
    const messages: string[] = [];
    let actions: string;
    if (state.kind === "active") actions = "active";
    else if (state.kind === "not_found") { actions = "not_found"; messages.push(`fallback.workflow: ${fb.workflow} not found in ${fb.repo} on GitHub (looked in .github/workflows/)`); }
    else if (state.kind === "not_installed") { actions = "not_installed"; messages.push(`fallback.repo: Spooky's GitHub App can't see ${fb.repo}`); }
    else if (state.kind === "inactive") { actions = `inactive:${state.state}`; messages.push(`fallback.workflow: ${fb.workflow} is not active on GitHub (${state.state}). Enable it, then save again.`); }
    else actions = "error";
    let file: string | undefined;
    if (text !== null) {
      const issues = workflowDispatchIssues(text, fb);
      file = issues.length ? issues[0].code : "ok";
      messages.push(...issues.map((i) => i.message));
    }
    return { ...base, actions, file, wouldRefuse: messages.length > 0, messages };
  } catch {
    return { ...base, actions: "error", wouldRefuse: false, messages: [] };
  }
}

/** The refusal text block mode would give, or null. In "log" mode always null. */
export function fallbackBlockMessage(check: FallbackCheck, mode: "log" | "block" = FALLBACK_CHECK_MODE): string | null {
  return mode === "block" && check.wouldRefuse ? check.messages.join("\n") : null;
}

/** The one warning a known-disabled workflow adds to a save's response. */
export function disabledWarning(workflow: string, state: string): string {
  return `${workflow} is disabled on GitHub (${state}). Enable it, or Spooky's fallback runs will fail to start.`;
}

/** After the save: one audit row of what the check said, and the warnings for the response. Never throws. */
export async function recordFallbackCheck(actor: Actor, jobId: string, check: FallbackCheck): Promise<string[]> {
  try {
    await appendAudit({ actor: actor.label, userId: actor.userId, action: "checkin.fallback_check", target: `checkin:${jobId}`, after: { repo: check.repo, workflow: check.workflow, ref: check.ref, actions: check.actions, ...(check.file === undefined ? {} : { file: check.file }), wouldRefuse: check.wouldRefuse } });
  } catch (err) {
    console.error("[fallback-check] audit not written", (err as Error).message.slice(0, 120));
  }
  const state = check.actions.startsWith("inactive:") ? check.actions.slice("inactive:".length) : null;
  return state && (DISABLED_STATES as readonly string[]).includes(state) ? [disabledWarning(check.workflow, state)] : [];
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** "fallback_dead:<jobId>:<YYYY-MM-DD>": one incident per job per day, also the alert's own dedupe key and the job's checked-today marker. */
export const deadFallbackKey = (jobId: string, nowMs: number) => `fallback_dead:${jobId}:${utcDay(nowMs)}`;

export const SWEEP_BUDGET_MS = 20_000;
export const SWEEP_CONCURRENCY = 4;
export const SWEEP_CALL_TIMEOUT_MS = 5_000;
export const SWEEP_MAX_PER_ACCOUNT_DAY = 25;

/** What the incident says for a state that needs one; null for active and unreadable. */
function incidentFor(state: WorkflowState, fb: StoredFallback): { what: string; text: string } | null {
  if (state.kind === "not_found") return { what: `${fb.workflow} is missing`, text: "Add the file at that ref, or change the job's fallback." };
  if (state.kind === "inactive") return { what: `${fb.workflow} is not active (${state.state})`, text: "Enable the workflow on GitHub, or clear the job's fallback." };
  if (state.kind === "not_installed") return { what: "", text: "Add the repo to the Spooky GitHub App's repositories, or change the job's fallback." };
  return null;
}

/**
 * Every watch run (an extra, after the heartbeat): each check-in with a saved fallback gets the Actions check
 * once per UTC day. A job is marked checked only after its check ran, so jobs left over when the 20 s budget
 * is spent are picked up by the next run that day. Four checks at a time, 5 s per call, 25 jobs per account
 * per day. A workflow that is missing or not active, or a repo the App can't see, raises one incident for
 * that job through its own alert path (alertMode and pause apply). An unreadable answer raises nothing.
 */
export async function sweepFallbackWorkflows(nowMs = Date.now(), opts: { budgetMs?: number; now?: () => number } = {}): Promise<{ checked: number; raised: number; left: number }> {
  const clock = opts.now ?? Date.now;
  const deadline = clock() + (opts.budgetMs ?? SWEEP_BUDGET_MS);
  const db = getDb();
  const day = utcDay(nowMs);
  const done = new Set((await db.select({ name: schema.systemHeartbeats.name }).from(schema.systemHeartbeats).where(like(schema.systemHeartbeats.name, `fallback_dead:%:${day}`))).map((r) => r.name));
  const jobs = await db.select().from(schema.checkinJobs).where(and(isNotNull(schema.checkinJobs.fallback), inArray(schema.checkinJobs.status, ["new", "up", "late", "down"])));
  const perAccount = new Map<string, number>();
  const queue: typeof jobs = [];
  for (const j of jobs) {
    if (done.has(deadFallbackKey(j.id, nowMs))) { perAccount.set(j.userId, (perAccount.get(j.userId) ?? 0) + 1); continue; }
    queue.push(j);
  }
  let checked = 0;
  let raised = 0;
  const worker = async () => {
    for (;;) {
      if (clock() >= deadline) return;
      const j = queue.shift();
      if (!j) return;
      const used = perAccount.get(j.userId) ?? 0;
      if (used >= SWEEP_MAX_PER_ACCOUNT_DAY) continue;
      perAccount.set(j.userId, used + 1);
      const fb = j.fallback as StoredFallback | null;
      if (!fb) continue;
      try {
        const state = await timeLimit(readWorkflowState(j.userId, fb.repo, fb.workflow, SWEEP_CALL_TIMEOUT_MS), SWEEP_CALL_TIMEOUT_MS + 500);
        // An unreadable answer is left unmarked: the next run tries again.
        if (state.kind === "error") continue;
        const incident = incidentFor(state, fb);
        if (incident) {
          const cantSee = `Spooky's GitHub App can't see ${fb.repo}`;
          await notifyJob(j, "job_failed", {
            subject: state.kind === "not_installed" ? `${j.name}: ${cantSee}` : `${j.name}: fallback workflow ${incident.what}`,
            text: `${j.name} has a fallback, ${fb.workflow} on ${fb.repo}. ${state.kind === "not_installed" ? cantSee : `GitHub says ${incident.what}`}, so when the job goes quiet Spooky's backup run would fail to start. ${incident.text}`,
            priority: "default",
            key: deadFallbackKey(j.id, nowMs),
            firstEpisode: false,
          });
          raised += 1;
        }
        await db.insert(schema.systemHeartbeats).values({ name: deadFallbackKey(j.id, nowMs), lastRunAt: new Date(nowMs), lastOk: true, detail: "checked" }).onConflictDoNothing({ target: schema.systemHeartbeats.name });
        checked += 1;
      } catch (err) {
        console.error("[fallback-check] job skipped", (err as Error).message.slice(0, 120));
      }
    }
  };
  await Promise.all(Array.from({ length: SWEEP_CONCURRENCY }, worker));
  return { checked, raised, left: queue.length };
}
