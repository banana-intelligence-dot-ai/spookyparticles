/**
 * The first screen after a Vercel install, as one pure function (no clock, no database, no React), so every
 * cap on it is a unit test. The Now screen asks it; it never asks the screen.
 *
 * none -> syncing -> watched | failed; failed -> Retry -> syncing; syncing past 2 minutes -> stalled (display
 * only: the run keeps going). Caps: poll every 3 s while syncing, at most 40 polls (2 minutes) per window, then
 * stalled with "Check again", at most 3 windows. Retry: at most 3 per connection per hour, the server answers 429 after.
 */
import { SYNC_STALE_MS } from "@/lib/sync-stale";

export const FIRST_RUN_POLL_MS = 3_000;
export const FIRST_RUN_MAX_POLLS = 40;
export const FIRST_RUN_MAX_WINDOWS = 3;
export const FIRST_RUN_STALLED_AFTER_MS = FIRST_RUN_POLL_MS * FIRST_RUN_MAX_POLLS;
export const FIRST_RUN_MAX_RETRIES_PER_HOUR = 3;

export type FirstRunState = "none" | "syncing" | "stalled" | "failed" | "watched";

export type FirstRunInput = {
  /** Jobs the first run watched (the event's count), 0 when it has not written yet. */
  watched: number;
  /** An active Vercel connection exists. */
  connected: boolean;
  /** The run the connection shows (src/lib/connections.ts pickShownRun): null before the first run starts. */
  run: { finishedAt: string | null; error: string | null; updatedAt: string } | null;
  /** Milliseconds since this window of watching began, and the clock; both passed in. */
  elapsedMs: number;
  nowMs: number;
};

export function firstRunState(i: FirstRunInput): FirstRunState {
  if (i.watched > 0) return "watched";
  if (!i.connected) return "none";
  const run = i.run;
  if (run?.finishedAt) return run.error ? "failed" : "none";
  // A run that stopped writing progress and never finished is hung, and counts as failed.
  if (run && i.nowMs - new Date(run.updatedAt).getTime() >= SYNC_STALE_MS) return "failed";
  return i.elapsedMs >= FIRST_RUN_STALLED_AFTER_MS ? "stalled" : "syncing";
}

/** Whether to ask again: only while syncing, and never past the poll cap of the current window. */
export function shouldPoll(state: FirstRunState, pollsInWindow: number): boolean {
  return state === "syncing" && pollsInWindow < FIRST_RUN_MAX_POLLS;
}

/** "Check again" opens a new window, up to the cap. */
export function canCheckAgain(windowsUsed: number): boolean {
  return windowsUsed < FIRST_RUN_MAX_WINDOWS;
}

/** The retry gate the server applies: how many retries this connection already had in the last hour. */
export function retryAllowed(retriesInLastHour: number): boolean {
  return retriesInLastHour < FIRST_RUN_MAX_RETRIES_PER_HOUR;
}
