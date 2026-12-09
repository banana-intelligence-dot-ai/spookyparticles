import { and, eq, gt, isNull } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Actor } from "@/lib/actor";
import { appendAudit } from "@/lib/audit";
import { ApiError } from "@/lib/api-error";
import { ignoredKeys } from "@/lib/ignores";
import { muteFor, mutesFor } from "@/lib/mutes";
import { CHECK_CATALOG } from "./catalog";
import { cleanNote, inProgress, MAX_ATTEMPTS, OPEN_FOR, queue, validPrUrl, type Outcome } from "./handoff";
import { checkReport, linkedRepo } from "./report";
import { declineMerge, grantedMerges, readMergeEvents, setMergeAllowed } from "./merge";
import { readChecks, missingTable } from "./store";
import { CHECK_KEYS, type CheckKey } from "./rules";

export async function readAttempts(userId: string) {
  try {
    return await getDb().select().from(schema.checkAttempts).where(eq(schema.checkAttempts.userId, userId));
  } catch (err) {
    if (missingTable(err, "check_attempts")) return [];
    throw err;
  }
}

async function context(userId: string) {
  const db = getDb();
  const [checks, nodes, attempts, merges] = await Promise.all([
    readChecks(userId), db.select().from(schema.nodes).where(eq(schema.nodes.userId, userId)), readAttempts(userId), readMergeEvents(userId),
  ]);
  return { checks, nodes, attempts, merges, report: checkReport(nodes, checks.rows, checks.ready, attempts, new Date(), merges) };
}

/** The open findings with their project names, for the merge rules. */
function namedFindings(report: Awaited<ReturnType<typeof context>>["report"], rows: Awaited<ReturnType<typeof context>>["checks"]["rows"]) {
  return report.projects.flatMap((p) => p.checks.filter((c) => c.id).map((c) => ({ ...rows.find((r) => r.id === c.id)!, project: p.repo ?? p.name })));
}

async function loadForMerge(userId: string, findingId: string) {
  const { checks, attempts, merges, report } = await context(userId);
  const finding = namedFindings(report, checks.rows).find((f) => f.id === findingId);
  return finding ? { finding, attempts, events: merges } : null;
}

export const allowMerge = (actor: Actor, findingId: string, allow: boolean) => setMergeAllowed(actor, findingId, allow, loadForMerge);
export const declineAgentMerge = (actor: Actor, findingId: string, note: unknown) => declineMerge(actor, findingId, note, loadForMerge);

export async function findingsReport(userId: string) { return (await context(userId)).report; }

/**
 * Take the next open finding, most serious first. With `only`, take that one finding: the person
 * handed it to this agent from the Check page. It must still be open to an agent (not fixed,
 * dismissed, waiting on a pull request, or out of tries); another finding in progress does not block it.
 */
export async function takeNext(actor: Actor, retried = false, only: string | null = null) {
  const { checks, attempts, merges: mergeEvents, report } = await context(actor.userId);
  // Pull requests the person let this agent merge come first, with the rules for merging them.
  const merges = checks.ready ? grantedMerges(namedFindings(report, checks.rows), attempts, mergeEvents, new Date()) : [];
  if (!checks.ready) return { finding: null, attempt: null, counts: { open: 0, waitingOnPerson: 0, needsPerson: 0, inProgress: 0 }, ready: false, merges };
  // Muted projects and cleared suggestions are not handed out. One the person hands over by name still is.
  const [mutes, cleared] = await Promise.all([mutesFor(actor.userId), ignoredKeys(actor.userId)]);
  const ordered = report.projects.filter((p) => !muteFor(mutes, p.repo ?? p.name, "check")).flatMap((p) => p.checks).filter((c) => c.id && (only ? c.id === only : !cleared.has(c.id))).map((c) => checks.rows.find((r) => r.id === c.id)!);
  if (only && !ordered.length) throw new ApiError(404, "not_found", "No such finding");
  const { active, eligible, counts } = queue(ordered, attempts);
  const row = ordered.find((r) => r.id === (active?.checkId ?? eligible[0]?.id));
  if (only && !row) throw new ApiError(409, "not_available", "This finding is not open to an agent now: it was fixed or dismissed, a pull request for it is waiting, or it used its three tries. Tell your person.");
  if (!row) return { finding: null, attempt: null, counts, merges };
  const project = report.projects.find((p) => p.checks.some((c) => c.id === row.id))!;
  const check = project.checks.find((c) => c.id === row.id)!;
  const key = row.check as CheckKey;
  const spec = CHECK_CATALOG[key];
  const finding = { id: row.id, project: project.name, repo: project.repo, productionUrl: project.productionUrl,
    check: key, title: check.title, severity: check.severity, why: check.why, limit: check.limit ?? null,
    fix: check.fix, evidence: check.evidence, ...spec.agent };
  if (active) return { finding, attempt: { id: active.id, number: attempts.filter((a) => a.checkId === row.id && row.firstOpenAt && a.takenAt >= row.firstOpenAt).length, max: MAX_ATTEMPTS, expiresAt: new Date(active.takenAt.getTime() + OPEN_FOR) }, counts, merges };
  try {
    const [attempt] = await getDb().insert(schema.checkAttempts).values({ userId: actor.userId, checkId: row.id, actor: actor.label }).returning();
    await appendAudit({ userId: actor.userId, actor: actor.label, action: "check.taken", target: `project_check:${row.id}` });
    return { finding, attempt: { id: attempt.id, number: attempts.filter((a) => a.checkId === row.id && row.firstOpenAt && a.takenAt >= row.firstOpenAt).length + 1, max: MAX_ATTEMPTS, expiresAt: new Date(attempt.takenAt.getTime() + OPEN_FOR) }, counts: { ...counts, inProgress: 1 }, merges };
  } catch (err) {
    if (missingTable(err, "check_attempts")) return { finding: null, attempt: null, counts, ready: false, merges };
    if ((err as { code?: string; cause?: { code?: string } }).code === "23514" || (err as { cause?: { code?: string } }).cause?.code === "23514") {
      if (!retried) return takeNext(actor, true, only);
      throw new ApiError(409, "finding_changed", "This finding changed. Ask for the next finding again");
    }
    throw err;
  }
}

export async function reportAttempt(actor: Actor, input: { findingId: string; outcome: Outcome; prUrl?: unknown; note?: unknown }) {
  if (!["pr_opened", "told_person", "could_not_fix", "not_a_problem"].includes(input.outcome)) throw new ApiError(400, "invalid_outcome", "Choose a valid outcome");
  const { checks, nodes, attempts } = await context(actor.userId);
  const row = checks.rows.find((r) => r.id === input.findingId);
  if (!row) throw new ApiError(404, "no_attempt", "No finding or in-progress attempt with that ID");
  const attempt = [...attempts].reverse().find((a) => a.checkId === row.id && row.firstOpenAt && a.takenAt >= row.firstOpenAt && inProgress(a, new Date()));
  if (!attempt) throw new ApiError(409, "no_attempt", "No in-progress attempt for this finding");
  const project = nodes.find((n) => n.id === row.nodeId);
  const repo = project ? linkedRepo(project) : null;
  if (input.outcome === "pr_opened" && !CHECK_KEYS.includes(row.check as CheckKey)) throw new ApiError(400, "invalid_check", "Unknown check");
  if (input.outcome === "pr_opened" && CHECK_CATALOG[row.check as CheckKey].agent.handoff !== "pull_request") throw new ApiError(400, "invalid_outcome", "This finding needs a person, not a pull request");
  if (input.outcome === "pr_opened" && !validPrUrl(input.prUrl, repo)) throw new ApiError(400, "invalid_pr_url", repo ? `Use a GitHub pull request URL in ${repo}` : "Use a GitHub pull request URL");
  if (input.outcome !== "pr_opened" && input.prUrl != null) throw new ApiError(400, "invalid_pr_url", "A pull request URL is only for pr_opened");
  let note: string | null;
  try { note = cleanNote(input.note); } catch { throw new ApiError(400, "invalid_note", "note must be text"); }
  try {
    const [updated] = await getDb().update(schema.checkAttempts).set({ outcome: input.outcome, prUrl: input.outcome === "pr_opened" ? input.prUrl as string : null, note, reportedAt: new Date() })
      .where(and(eq(schema.checkAttempts.id, attempt.id), eq(schema.checkAttempts.userId, actor.userId), eq(schema.checkAttempts.checkId, row.id), isNull(schema.checkAttempts.reportedAt), gt(schema.checkAttempts.takenAt, new Date(Date.now() - OPEN_FOR)))).returning();
    if (!updated) throw new ApiError(409, "already_reported", "This attempt was already reported");
    await appendAudit({ userId: actor.userId, actor: actor.label, action: "check.reported", target: `project_check:${row.id}`, after: { attemptId: attempt.id, outcome: input.outcome } });
    return { findingId: row.id, attemptId: attempt.id, outcome: updated.outcome, reportedAt: updated.reportedAt };
  } catch (err) {
    if (missingTable(err, "check_attempts")) throw new ApiError(503, "checks_unavailable", "The handoff is not available yet");
    throw err;
  }
}
