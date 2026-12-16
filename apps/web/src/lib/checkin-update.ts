import type { Actor } from "@/lib/actor";
import { cleanCount, cleanFactory, cleanPausedUntil, cleanMetricName, cleanMinutes, cleanName, cleanOwner, cleanRuleNumber, getJob, updateJob } from "@/lib/checkins";
import { ApiError } from "@/lib/api-error";
import { alertModeInput } from "@/lib/checkin-alert-mode";
import { cleanFailRateWindow } from "@/lib/checkin-fail-rate";
import { cleanFallback, fallbackRepoProblem, FallbackLimitError } from "@/lib/fallback";
import { fallbackBlockMessage, recordFallbackCheck, runFallbackCheck, type FallbackCheck } from "@/lib/fallback-check";
import { MAX_PROBES_PER_ACCOUNT, probeRoomLeft, validateOutcomeInput } from "@/lib/probes";

/** Shared PATCH validation and audited update for REST and MCP. */
/** A path on several schedules is set at Vercel: a time zone or probe edit would have to guess which schedule it meant. Plain jobs are never refused. */
export function severalSchedulesRefusal(current: { schedules?: unknown[] }, body: Record<string, unknown>): string | null {
  return (current.schedules?.length ?? 0) > 1 && body.schedule === undefined
    ? "This job watches several schedules from Vercel. Set a single schedule to replace them, or change them in Vercel." : null;
}

export async function updateJobFromBody(actor: Actor, id: string, body: Record<string, unknown>, onWarnings?: (warnings: string[]) => void, onCheck?: (check: FallbackCheck) => void) {
  const patch: Parameters<typeof updateJob>[2] = {};
  if (body.alertMode !== undefined) {
    const alertMode = alertModeInput(body.alertMode);
    if (!alertMode) throw new ApiError(400, "alertMode", "alertMode: normal or fixer_only");
    patch.alertMode = alertMode;
  }
  if (body.schedule !== undefined || body.timeZone !== undefined || body.probe !== undefined) {
    const current = await getJob(actor.userId, id);
    if (!current) throw new ApiError(404, "not_found", "No such job");
    if (current.source !== "manual") throw new ApiError(400, "outcome", "Only manual jobs can set a schedule or probe");
    const refusal = severalSchedulesRefusal(current, body);
    if (refusal) throw new ApiError(400, "outcome", refusal);
    try {
      const outcome = validateOutcomeInput(body.schedule === undefined ? current.schedule : body.schedule, body.timeZone === undefined ? current.timeZone : body.timeZone, body.probe === undefined ? current.probe : body.probe);
      if (body.schedule !== undefined) patch.schedule = outcome.schedule;
      if (body.timeZone !== undefined) patch.timeZone = outcome.timeZone;
      if (body.probe !== undefined) patch.probe = outcome.probe;
    } catch (err) { throw new ApiError(400, "outcome", (err as Error).message); }
    if (patch.probe && !current.probe && !(await probeRoomLeft(actor.userId, id))) throw new ApiError(400, "outcome", `probe: at most ${MAX_PROBES_PER_ACCOUNT} watched URLs per account`);
  }
  let check: FallbackCheck | null = null;
  if (body.fallback !== undefined) {
    try {
      const fallback = cleanFallback(body.fallback);
      const problem = fallback ? await fallbackRepoProblem(actor.userId, fallback) : null;
      if (problem) throw new Error(problem);
      // Log mode: this never refuses. It is recorded after the save.
      check = fallback ? await runFallbackCheck(actor.userId, fallback) : null;
      const blocked = check ? fallbackBlockMessage(check) : null;
      if (blocked) throw new Error(blocked);
      patch.fallback = fallback;
    } catch (err) { throw new ApiError(err instanceof FallbackLimitError ? 422 : 400, "fallback", (err as Error).message); }
  }
  if (body.name !== undefined) {
    const name = cleanName(body.name);
    if (!name) throw new ApiError(400, "name", "name: 2 to 80 characters");
    patch.name = name;
  }
  if (body.factory !== undefined) {
    const factory = body.factory === null ? null : cleanFactory(body.factory);
    if (body.factory !== null && factory === null) throw new ApiError(400, "factory", "factory: 1 to 60 characters");
    patch.factory = factory;
  }
  if (body.metricName !== undefined) {
    const metricName = body.metricName === null ? null : cleanMetricName(body.metricName);
    if (body.metricName !== null && metricName === null) throw new ApiError(400, "metricName", "metricName: 1 to 60 characters");
    patch.metricName = metricName;
  }
  if (body.periodMinutes !== undefined) {
    const p = cleanMinutes(body.periodMinutes, null);
    if (!p) throw new ApiError(400, "period", "periodMinutes: whole minutes, 1 to 44640");
    patch.periodMinutes = p;
  }
  if (body.graceMinutes !== undefined) {
    const g = cleanMinutes(body.graceMinutes, null, 60 * 24 * 7);
    if (g === null) throw new ApiError(400, "grace", "graceMinutes: whole minutes");
    patch.graceMinutes = g;
  }
  if (body.project !== undefined) patch.project = typeof body.project === "string" && body.project.trim() ? body.project.trim().slice(0, 120) : null;
  if (body.owner !== undefined) {
    const owner = cleanOwner(body.owner);
    if (owner && owner.length > 80 || body.owner !== null && typeof body.owner !== "string") throw new ApiError(400, "owner", "owner: up to 80 characters");
    patch.owner = owner;
  }
  if (body.maxRunMinutes !== undefined) {
    const minutes = cleanMinutes(body.maxRunMinutes, null, 10080);
    if (body.maxRunMinutes !== null && minutes === null) throw new ApiError(400, "max_run_minutes", "maxRunMinutes: whole minutes, 1 to 10080");
    patch.maxRunMinutes = minutes;
  }
  if (body.minCount !== undefined) {
    const count = body.minCount === null ? null : cleanCount(body.minCount);
    if (body.minCount !== null && count === null) throw new ApiError(400, "min_count", "minCount: whole count, 0 to 1000000000");
    patch.minCount = count;
  }
  if (body.failRateThreshold !== undefined) {
    const threshold = cleanCount(body.failRateThreshold, 100);
    if (threshold === null || threshold < 1) throw new ApiError(400, "fail_rate_threshold", "failRateThreshold: whole percent, 1 to 100");
    patch.failRateThreshold = threshold;
  }
  if (body.failRateMinAttempts !== undefined) {
    const attempts = cleanCount(body.failRateMinAttempts);
    if (attempts === null || attempts < 1) throw new ApiError(400, "fail_rate_min_attempts", "failRateMinAttempts: whole count, at least 1");
    patch.failRateMinAttempts = attempts;
  }
  if (body.failRateWindow !== undefined) {
    const window = cleanFailRateWindow(body.failRateWindow);
    if (window === null) throw new ApiError(400, "fail_rate_window", "failRateWindow: 24h or ping");
    patch.failRateWindow = window;
  }
  if (body.mode !== undefined) {
    if (body.mode !== "total" && body.mode !== "count") throw new ApiError(400, "mode", "mode: total or count");
    patch.mode = body.mode;
  }
  if (body.resetText !== undefined) {
    const resetText = body.resetText === null ? null : typeof body.resetText === "string" ? body.resetText.trim().replace(/\s+/g, " ") : null;
    if (body.resetText !== null && (resetText === null || resetText.length > 120)) throw new ApiError(400, "reset_text", "resetText: up to 120 characters");
    patch.resetText = resetText;
  }
  for (const key of ["cap", "dailyThreshold", "milestone"] as const) {
    if (body[key] === undefined) continue;
    const value = body[key] === null ? null : cleanRuleNumber(body[key]);
    if (body[key] !== null && value === null) throw new ApiError(400, key, `${key}: positive finite number`);
    patch[key] = value;
  }
  if (body.paused === false && body.pausedUntil !== undefined && body.pausedUntil !== null) throw new ApiError(400, "paused_until", "paused false clears a timed pause; send pausedUntil null or leave it out");
  if (body.pausedUntil !== undefined) {
    const until = cleanPausedUntil(body.pausedUntil);
    if (!until.ok) throw new ApiError(400, "paused_until", until.message);
    patch.pausedUntil = until.value;
  }
  if (typeof body.paused === "boolean") patch.paused = body.paused;
  if (typeof body.retired === "boolean") patch.retired = body.retired;
  const job = await updateJob(actor.userId, id, patch, actor.label);
  if (!job) throw new ApiError(404, "not_found", "No such job");
  if (check) { const warnings = await recordFallbackCheck(actor, job.id, check); onWarnings?.(warnings); onCheck?.(check); }
  return job;
}
