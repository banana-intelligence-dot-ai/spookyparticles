/**
 * One rule for "watched": the job is not retired, and either a person added it (manual) or, for a found
 * one, it is not paused and Spooky can read its evidence. The setup card uses it; checkins.ts view() holds the
 * same rule inline for the API watched flag (kept as is so this change leaves the #103 probe files alone).
 */
export type WatchedInput = { status: string; source: string; evidenceState: string | null };

export function jobIsWatched(j: WatchedInput): boolean {
  return j.status !== "retired" && (j.source === "manual" || (j.status !== "paused" && j.evidenceState === "ok"));
}
