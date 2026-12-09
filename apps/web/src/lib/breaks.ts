import { and, desc, eq, gte, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Actor } from "@/lib/actor";
import { ApiError } from "@/lib/api-error";
import { createJobFromBody } from "@/lib/checkin-create";
import type { JobView } from "@/lib/checkins";
import { judge, MAX_PROBES_PER_ACCOUNT, probeRoomLeft, todayInTimeZone, validateOutcomeInput } from "@/lib/probes";

export const NOTICED_BY = ["spooky", "agent", "person", "user"] as const;
export type NoticedBy = (typeof NOTICED_BY)[number];
export type BreakView = { id: string; what: string; howToSee: string; noticedBy: NoticedBy; noticedAt: string; project: string | null; checkJobId: string | null; createdAt: string };

const MAX_SAMPLE_BYTES = 256 * 1024;
const FUTURE_SLACK_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const LIST_LIMIT = 100;
/** Full ISO 8601 with a zone. Date.parse alone takes "12/04/2026" and zone-less times in server local time. */
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

function cleanText(value: unknown, field: string, min: number, max: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < min || text.length > max) throw new ApiError(400, field, `${field}: ${min} to ${max} characters`);
  return text;
}

function cleanNoticedAt(value: unknown, nowMs: number): Date {
  if (value === undefined || value === null) return new Date(nowMs);
  const ms = typeof value === "string" && ISO_WITH_ZONE.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw new ApiError(400, "noticedAt", "noticedAt: an ISO time");
  if (ms > nowMs + FUTURE_SLACK_MS) throw new ApiError(400, "noticedAt", "noticedAt: not in the future");
  if (ms < nowMs - 365 * DAY_MS) throw new ApiError(400, "noticedAt", "noticedAt: within the last 365 days");
  return new Date(ms);
}

function view(row: typeof schema.breaks.$inferSelect): BreakView {
  return { id: row.id, what: row.what, howToSee: row.howToSee, noticedBy: row.noticedBy, noticedAt: row.noticedAt.toISOString(), project: row.project, checkJobId: row.checkJobId, createdAt: row.createdAt.toISOString() };
}

/**
 * Records a production break and, when a check comes with it, keeps that check only if it fails
 * on the broken output the caller supplies. Every validation and the proof run before any write.
 * failingSample is used once for the proof and never stored or returned. The response says only
 * that the proof passed, never the judge's note, which can quote values from the sample.
 */
export async function reportBreak(actor: Actor, body: Record<string, unknown>): Promise<{ break: BreakView; check: JobView | null; proof: "fails_on_broken_output" | null }> {
  const now = new Date();
  const what = cleanText(body.what, "what", 3, 200);
  const howToSee = cleanText(body.howToSee, "howToSee", 3, 500);
  if (!NOTICED_BY.includes(body.noticedBy as NoticedBy)) throw new ApiError(400, "noticedBy", "noticedBy: spooky, agent, person or user");
  const noticedBy = body.noticedBy as NoticedBy;
  if (body.project != null && typeof body.project !== "string") throw new ApiError(400, "project", "project: up to 120 characters");
  const project = typeof body.project === "string" && body.project.trim() ? body.project.trim() : null;
  if (project && project.length > 120) throw new ApiError(400, "project", "project: up to 120 characters");
  const noticedAt = cleanNoticedAt(body.noticedAt, now.getTime());

  let jobBody: Record<string, unknown> | null = null;
  let proof: "fails_on_broken_output" | null = null;
  if (body.check != null) {
    if (typeof body.check !== "object" || Array.isArray(body.check)) throw new ApiError(400, "check", "check: an object like the create job body, plus failingSample");
    const { failingSample, ...rest } = body.check as Record<string, unknown>;
    const probe = rest.probe as Record<string, unknown> | null | undefined;
    if (!probe || typeof probe !== "object" || Array.isArray(probe) || probe.page !== undefined || probe.expect === undefined) throw new ApiError(400, "check", "check.probe must be a JSON check (url and expect)");
    if (failingSample === undefined) throw new ApiError(400, "failingSample", "check.failingSample: the JSON the broken thing returned is required");
    const sampleText = JSON.stringify(failingSample);
    if (sampleText === undefined || Buffer.byteLength(sampleText, "utf8") > MAX_SAMPLE_BYTES) throw new ApiError(400, "failingSample", "check.failingSample: JSON of at most 256 KB");
    let outcome: ReturnType<typeof validateOutcomeInput>;
    try { outcome = validateOutcomeInput(rest.schedule, rest.timeZone, rest.probe); } catch (err) { throw new ApiError(400, "check", `check.${(err as Error).message}`); }
    if (!outcome.probe || !("expect" in outcome.probe)) throw new ApiError(400, "check", "check.probe must be a JSON check (url and expect)");
    const verdict = judge(failingSample, outcome.probe.expect, todayInTimeZone(now.getTime(), outcome.timeZone ?? "UTC"), now);
    if (verdict.ok) throw new ApiError(400, "check_passes_old_case", "This check passes on the broken output, so it would not have caught this break.");
    if (!(await probeRoomLeft(actor.userId))) throw new ApiError(400, "check", `check.probe: at most ${MAX_PROBES_PER_ACCOUNT} watched URLs per account`);
    jobBody = rest;
    proof = "fails_on_broken_output";
  }

  const job = jobBody ? await createJobFromBody(actor, jobBody) : null;
  const [row] = await getDb()
    .insert(schema.breaks)
    .values({ userId: actor.userId, what, howToSee, noticedBy, noticedAt, project, checkJobId: job?.id ?? null })
    .returning();
  return { break: view(row), check: job, proof };
}

/** Breaks noticed since a time (default 30 days), newest first, at most 100, and the share Spooky noticed first over all of them. */
export async function listBreaks(userId: string, sinceIso?: string | null): Promise<{ breaks: BreakView[]; score: { since: string; total: number; spookyFirst: number; share: number | null } }> {
  let sinceMs = Date.now() - 30 * DAY_MS;
  if (sinceIso != null && sinceIso !== "") {
    sinceMs = Date.parse(sinceIso);
    if (!Number.isFinite(sinceMs)) throw new ApiError(400, "since", "since: an ISO time");
  }
  const since = new Date(sinceMs);
  const t = schema.breaks;
  const where = and(eq(t.userId, userId), gte(t.noticedAt, since));
  const db = getDb();
  const [rows, [tally]] = await Promise.all([
    db.select().from(t).where(where).orderBy(desc(t.noticedAt)).limit(LIST_LIMIT),
    db.select({ total: sql<number>`count(*)::int`, spookyFirst: sql<number>`(count(*) filter (where ${t.noticedBy} = 'spooky'))::int` }).from(t).where(where),
  ]);
  const total = Number(tally?.total ?? 0);
  const spookyFirst = Number(tally?.spookyFirst ?? 0);
  return { breaks: rows.map(view), score: { since: since.toISOString(), total, spookyFirst, share: total ? spookyFirst / total : null } };
}
