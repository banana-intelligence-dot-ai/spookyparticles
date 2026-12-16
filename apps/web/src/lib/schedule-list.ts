/**
 * One watched Vercel cron is one project and path, and a path can run on several schedules (09:00 and 15:00, or hourly and daily).
 * The job's `schedule` column holds them as one newline-joined list, sorted so the same set always reads the same. A zone that differs
 * from the job's own is kept after " @". A single schedule is stored as the plain cron, exactly as before. Every reader of a job's timing
 * goes through the helpers here, so a job is due at the earliest next run of ANY of its schedules.
 */
import { expectedRuns, nextRun, validSchedule } from "@/lib/vercel-schedules";

export type ListedSchedule = { schedule: string; timeZone: string | null };
export type ZonedSchedule = { schedule: string; timeZone: string };

const ZONE_MARK = " @";

export function joinSchedules(list: ListedSchedule[], jobZone: string | null): string {
  const zone = jobZone ?? "UTC";
  const lines = list.map((s) => ((s.timeZone ?? "UTC") === zone ? s.schedule : `${s.schedule}${ZONE_MARK}${s.timeZone}`));
  return [...new Set(lines)].sort().join("\n");
}

/** A stored value with no newline is one plain cron in the job's zone, however it looks. */
export function parseSchedules(stored: string, jobZone: string): ZonedSchedule[] {
  if (!stored.includes("\n")) return [{ schedule: stored, timeZone: jobZone }];
  const parsed = stored.split("\n").filter(Boolean).map((line) => {
    const cut = line.lastIndexOf(ZONE_MARK);
    return cut > 0 ? { schedule: line.slice(0, cut), timeZone: line.slice(cut + ZONE_MARK.length) } : { schedule: line, timeZone: jobZone };
  });
  // One cron typed across two lines ("0 9\n* * *") is one cron: read with the newlines as spaces it is valid, and a real list (10 fields or more) never is.
  // Anything else is a list: its unreadable lines are skipped by the readers, and the readable ones keep being watched.
  const collapsed = stored.trim().replace(/\s+/g, " ");
  if (parsed.length === 0 || validSchedule(collapsed)) return [{ schedule: collapsed, timeZone: jobZone }];
  return parsed;
}

export function scheduleCount(stored: string | null | undefined): number {
  return stored ? parseSchedules(stored, "UTC").length : 0;
}

/** The earliest next run, after `afterMs`, of any schedule in the list. Null when none can be read. */
export function nextOfSchedules(stored: string, afterMs: number, jobZone = "UTC"): number | null {
  let best: number | null = null;
  for (const s of parseSchedules(stored, jobZone)) {
    const next = nextRun(s.schedule, afterMs, s.timeZone);
    if (next !== null && (best === null || next < best)) best = next;
  }
  return best;
}

/** Every run of any schedule in (afterMs, throughMs], sorted, once each, capped at `limit`. Null when none can be read. */
export function expectedOfSchedules(stored: string, afterMs: number, throughMs: number, limit: number, jobZone = "UTC"): number[] | null {
  const all = parseSchedules(stored, jobZone);
  if (all.length === 1) return expectedRuns(all[0].schedule, afterMs, throughMs, limit, all[0].timeZone);
  const lists = all.map((s) => expectedRuns(s.schedule, afterMs, throughMs, limit, s.timeZone)).filter((l): l is number[] => l !== null);
  if (lists.length === 0) return null;
  // No dedupe: two different schedules that land in the same minute are two runs, each judged on its own evidence.
  return lists.flat().sort((a, b) => a - b).slice(0, limit);
}

export function schedulePeriodOf(schedule: string, timeZone: string, fromMs: number): number {
  const first = nextRun(schedule, fromMs, timeZone);
  const second = first === null ? null : nextRun(schedule, first, timeZone);
  return first !== null && second !== null ? Math.max(1, Math.round((second - first) / 60_000)) : 1440;
}

/** The schedule with the shortest gap between runs: it sets the period and the grace. `index` is its place in the list. */
export function tightestSchedule(stored: string, jobZone: string, fromMs: number): { schedule: string; periodMinutes: number; index: number } {
  const all = parseSchedules(stored, jobZone);
  let best = { schedule: all[0]?.schedule ?? "", periodMinutes: 1440, index: 0 };
  let found = false;
  all.forEach((s, index) => {
    // A schedule that never fires cannot set the period.
    if (nextRun(s.schedule, fromMs, s.timeZone) === null) return;
    const periodMinutes = schedulePeriodOf(s.schedule, s.timeZone, fromMs);
    if (!found || periodMinutes < best.periodMinutes) { best = { schedule: s.schedule, periodMinutes, index }; found = true; }
  });
  return best;
}

/** The list for API, MCP and help output: one entry per schedule, each with its own zone. */
export function scheduleList(stored: string | null | undefined, jobZone: string | null | undefined): { cron: string; timeZone: string }[] {
  return stored ? parseSchedules(stored, jobZone ?? "UTC").map((s) => ({ cron: s.schedule, timeZone: s.timeZone })) : [];
}

/** What a person reads: one cron as it is, several joined with " + ". */
export function scheduleLabel(stored: string): string {
  return parseSchedules(stored, "UTC").map((s) => s.schedule).join(" + ");
}
