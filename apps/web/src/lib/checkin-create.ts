import type { Actor } from "@/lib/actor";
import { cleanCount, cleanFactory, cleanMetricName, cleanMinutes, cleanName, cleanOwner, cleanRuleNumber, createJob, schedulePeriodMinutes } from "@/lib/checkins";
import { ApiError } from "@/lib/api-error";
import { alertModeInput } from "@/lib/checkin-alert-mode";
import { cleanFailRateWindow } from "@/lib/checkin-fail-rate";
import { cleanFallback, fallbackRepoProblem, FallbackLimitError } from "@/lib/fallback";
import { fallbackBlockMessage, recordFallbackCheck, runFallbackCheck, type FallbackCheck } from "@/lib/fallback-check";
import { MAX_PROBES_PER_ACCOUNT, probeRoomLeft, validateOutcomeInput, type Probe } from "@/lib/probes";
import { cleanRef, recordUsage } from "@/lib/analytics/usage";

/** The grace a job gets when none is given: a tenth of its period, 5 to 60 minutes. */
export const defaultGraceMinutes = (periodMinutes: number) => Math.max(5, Math.min(60, Math.round(periodMinutes / 10)));

type JobTiming = { name: string; schedule: string | null; timeZone: string | null; periodMinutes: number; graceMinutes: number };

export function cleanJobTiming(body: Record<string, unknown>, nowMs: number): JobTiming;
export function cleanJobTiming(body: Record<string, unknown>, nowMs: number, probe: unknown): JobTiming & { probe: Probe | null };
/** The one validator for the name and timing fields shared by normal and unclaimed job creation. */
export function cleanJobTiming(body: Record<string, unknown>, nowMs: number, probe?: unknown): JobTiming | JobTiming & { probe: Probe | null } {
  const name = cleanName(body.name);
  if (!name) throw new ApiError(400, "name", "name: 2 to 80 characters");
  let outcome: ReturnType<typeof validateOutcomeInput>;
  try { outcome = validateOutcomeInput(body.schedule, body.timeZone, probe); }
  catch (err) { throw new ApiError(400, "outcome", (err as Error).message); }
  const periodMinutes = cleanMinutes(body.periodMinutes, outcome.schedule ? schedulePeriodMinutes(outcome.schedule, outcome.timeZone ?? "UTC", nowMs) : null);
  if (!periodMinutes) throw new ApiError(400, "period", "periodMinutes: whole minutes, 1 to 44640");
  const graceMinutes = cleanMinutes(body.graceMinutes, defaultGraceMinutes(periodMinutes), 60 * 24 * 7);
  if (graceMinutes === null) throw new ApiError(400, "grace", "graceMinutes: whole minutes");
  const timing = { name, schedule: outcome.schedule, timeZone: outcome.timeZone, periodMinutes, graceMinutes };
  return arguments.length >= 3 ? { ...timing, probe: outcome.probe } : timing;
}

/** Validates a new-job body and creates the job. Shared by POST /api/v1/checkins and the MCP create_job tool. */
export async function createJobFromBody(actor: Actor, body: Record<string, unknown>, options: { unionSchedule?: string; externalRef?: string; vercelConnectionId?: string; vercelProjectId?: string; path?: string; onInserted?: (inserted: boolean) => void; onWarnings?: (warnings: string[]) => void; onCheck?: (check: FallbackCheck) => void } = {}) {
  const ref = body.ref === undefined ? null : typeof body.ref === "string" ? cleanRef(body.ref) : null;
  if (body.ref !== undefined && !ref) throw new ApiError(400, "ref", "ref: 2 to 40 lowercase letters, digits or hyphens");
  const { name, schedule, timeZone, periodMinutes, graceMinutes, probe } = cleanJobTiming(body, Date.now(), body.probe);
  const factory = body.factory == null ? null : cleanFactory(body.factory);
  if (body.factory != null && factory === null) throw new ApiError(400, "factory", "factory: 1 to 60 characters");
  const metricName = body.metricName == null ? null : cleanMetricName(body.metricName);
  if (body.metricName != null && metricName === null) throw new ApiError(400, "metricName", "metricName: 1 to 60 characters");
  if (probe && !(await probeRoomLeft(actor.userId))) throw new ApiError(400, "outcome", `probe: at most ${MAX_PROBES_PER_ACCOUNT} watched URLs per account`);
  const project = typeof body.project === "string" && body.project.trim() ? body.project.trim().slice(0, 120) : null;
  const owner = cleanOwner(body.owner);
  if (owner && owner.length > 80 || body.owner !== undefined && body.owner !== null && typeof body.owner !== "string") throw new ApiError(400, "owner", "owner: up to 80 characters");
  const maxRunMinutes = cleanMinutes(body.maxRunMinutes, null, 10080);
  if (body.maxRunMinutes != null && maxRunMinutes === null) throw new ApiError(400, "max_run_minutes", "maxRunMinutes: whole minutes, 1 to 10080");
  const minCount = body.minCount == null ? null : cleanCount(body.minCount);
  if (body.minCount != null && minCount === null) throw new ApiError(400, "min_count", "minCount: whole count, 0 to 1000000000");
  const failRateThreshold = body.failRateThreshold === undefined ? 10 : cleanCount(body.failRateThreshold, 100);
  if (failRateThreshold === null || failRateThreshold < 1) throw new ApiError(400, "fail_rate_threshold", "failRateThreshold: whole percent, 1 to 100");
  const failRateMinAttempts = body.failRateMinAttempts === undefined ? 5 : cleanCount(body.failRateMinAttempts);
  if (failRateMinAttempts === null || failRateMinAttempts < 1) throw new ApiError(400, "fail_rate_min_attempts", "failRateMinAttempts: whole count, at least 1");
  const failRateWindow = body.failRateWindow === undefined ? "24h" : cleanFailRateWindow(body.failRateWindow);
  if (failRateWindow === null) throw new ApiError(400, "fail_rate_window", "failRateWindow: 24h or ping");
  const mode = body.mode === undefined ? "total" : body.mode;
  const alertMode = alertModeInput(body.alertMode === undefined ? "normal" : body.alertMode);
  if (!alertMode) throw new ApiError(400, "alertMode", "alertMode: normal or fixer_only");
  if (mode !== "total" && mode !== "count") throw new ApiError(400, "mode", "mode: total or count");
  const resetText = body.resetText == null ? null : typeof body.resetText === "string" ? body.resetText.trim().replace(/\s+/g, " ") : null;
  if (body.resetText != null && (resetText === null || resetText.length > 120)) throw new ApiError(400, "reset_text", "resetText: up to 120 characters");
  const rules = Object.fromEntries((["cap", "dailyThreshold", "milestone"] as const).map((key) => {
    const value = body[key] == null ? null : cleanRuleNumber(body[key]);
    if (body[key] != null && value === null) throw new ApiError(400, key, `${key}: positive finite number`);
    return [key, value];
  })) as { cap: number | null; dailyThreshold: number | null; milestone: number | null };
  let fallback: ReturnType<typeof cleanFallback> = null;
  let check: FallbackCheck | null = null;
  if (body.fallback != null) {
    try {
      fallback = cleanFallback(body.fallback);
      const problem = fallback ? await fallbackRepoProblem(actor.userId, fallback) : null;
      if (problem) throw new Error(problem);
      // Log mode: this never refuses. It is recorded after the save, when the job has an id.
      check = fallback ? await runFallbackCheck(actor.userId, fallback) : null;
      const blocked = check ? fallbackBlockMessage(check) : null;
      if (blocked) throw new Error(blocked);
    } catch (err) { throw new ApiError(err instanceof FallbackLimitError ? 422 : 400, "fallback", (err as Error).message); }
  }
  const job = await createJob({ userId: actor.userId, name, factory, metricName, periodMinutes, graceMinutes, project, owner, alertMode, maxRunMinutes, minCount, failRateThreshold, failRateMinAttempts, failRateWindow, mode, resetText, ...rules, schedule: options.unionSchedule ?? schedule, timeZone, probe, fallback, actor: actor.label, externalRef: options.externalRef, vercelConnectionId: options.vercelConnectionId, vercelProjectId: options.vercelProjectId, path: options.path, onInserted: options.onInserted });
  if (check) { const warnings = await recordFallbackCheck(actor, job.id, check); options.onWarnings?.(warnings); options.onCheck?.(check); }
  if (ref) await recordUsage({ event: "checkin_created", userId: actor.userId, arrival: { ref } });
  return job;
}
