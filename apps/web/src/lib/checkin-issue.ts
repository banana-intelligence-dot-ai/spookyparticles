export type JobIssue = "failed" | "quiet" | "never_checked_in";

/** Pure classification shared by live check-ins and agent-facing summaries. */
export function jobIssue(job: { status: string; lastPingKind: string | null; failRateBreached?: boolean }): JobIssue | null {
  if (job.status === "never_checked_in") return "never_checked_in";
  if (job.status === "down" && job.failRateBreached) return "failed";
  if (job.status === "down" && job.lastPingKind !== "fail") return "quiet";
  if (job.status === "down" && job.lastPingKind === "fail") return "failed";
  return null;
}
