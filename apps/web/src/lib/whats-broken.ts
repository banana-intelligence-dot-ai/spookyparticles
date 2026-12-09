import type { IncidentClaim, IncidentsReport } from "./incidents-core";
import { jobIssue } from "./checkin-issue";

type BrokenJob = {
  name: string;
  project: string | null;
  status: string;
  lastPingAt: string | null;
  lastPingKind: string | null;
  lastNote: string | null;
  nextDueAt: string | null;
  createdAt: string;
};

/** Pure result builder shared by the live and sample whats_broken tools. */
export function formatWhatsBroken(report: IncidentsReport, jobs: BrokenJob[], claims: IncidentClaim[]) {
  return {
    checkedAt: report.checkedAt,
    claims,
    failedDeploys: report.incidents.filter((incident) => incident.kind === "deploy_failed"),
    pushesNotDeployed: report.incidents.filter((incident) => incident.kind === "push_not_deployed"),
    failedRuns: jobs.filter((job) => jobIssue(job) === "failed").map((job) => ({
      name: job.name, project: job.project, at: job.lastPingAt, cause: job.lastNote,
    })),
    quietJobs: jobs.filter((job) => jobIssue(job) === "quiet").map((job) => ({
      name: job.name, project: job.project, status: job.status, lastCheckIn: job.lastPingAt, nextDue: job.nextDueAt,
    })),
    neverCheckedInJobs: jobs.filter((job) => jobIssue(job) === "never_checked_in").map((job) => ({
      name: job.name, project: job.project, status: job.status, createdAt: job.createdAt,
    })),
  };
}
