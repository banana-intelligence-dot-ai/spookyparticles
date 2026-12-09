/** The same current deployment and job incidents for REST and MCP readers. */
import { jobIssue, listJobs, type JobView } from "./checkins";
import { alarmFor, alarmsFor } from "./alarms";
import { clearedJobIds, ignoredKeys } from "./ignores";
import { muteFor, mutesFor } from "./mutes";
import { refreshRepoQuietly } from "./github-refresh";
import { failedDeployments } from "./projects";
import { resyncHostsQuietlyFor } from "./sync";
import { pushAlertKey } from "./push-no-deploy";
import { pushNoDeployFor, type LinkedPushFinding } from "./push-no-deploy-store";
import {
  incidentOneLine,
  jobReachesSession,
  matchesIncidentProject,
  type DeployIncident,
  type Incident,
  type IncidentsReport,
  type JobIncident,
  type PushIncident,
} from "./incidents-core";

export {
  formatIncidentsText,
  jobReachesSession,
  matchesIncidentProject,
  type DeployIncident,
  type Incident,
  type IncidentsReport,
  type JobIncident,
  type PushIncident,
} from "./incidents-core";

const WINDOW_MS = 30 * 86_400_000;

export function pushIncident(f: LinkedPushFinding): PushIncident {
  return { kind: "push_not_deployed", key: pushAlertKey(f.project, f.sha), project: f.project,
    commit: { sha: f.sha, message: f.message, at: f.at }, minutesSince: f.minutesSince,
    cause: `Pushed to ${f.branch} ${f.minutesSince} minutes ago and Vercel has no deployment for it. The Git link may be broken: check the project's Git settings in Vercel.` };
}

/**
 * Jobs that can still reach an agent: not on a project the owner stopped watching, not cleared from the open list,
 * and not log only (the owner asked that nobody be told; the jobs list still shows its real status).
 */
export async function watchedJobs(userId: string): Promise<JobView[]> {
  const [jobs, mutes, cleared] = await Promise.all([listJobs(userId), mutesFor(userId), clearedJobIds(userId)]);
  return jobs.filter((j) => j.alertMode !== "log_only" && !muteFor(mutes, j.project, "job") && !cleared.has(j.id));
}

export async function incidentsFor(userId: string, project = ""): Promise<IncidentsReport> {
  const name = project.trim().toLowerCase();
  const refreshed = name ? await refreshRepoQuietly(userId, name) : "skipped";
  await resyncHostsQuietlyFor(userId);
  const now = Date.now();
  const [deployments, jobs, mutes, alarms, pushes, ignored] = await Promise.all([failedDeployments(userId), watchedJobs(userId), mutesFor(userId), alarmsFor(userId), pushNoDeployFor(userId, now), ignoredKeys(userId)]);
  const failed = deployments.filter((d) => d.at && now - Date.parse(d.at) <= WINDOW_MS);
  const deployIncidents = failed
    .map((d) => {
      const projectName = d.name.replace(/\s+\(.*\)$/, "");
      const trailingName = d.name.match(/\(([^()]*)\)\s*$/)?.[1] ?? null;
      const alarm = alarmFor(alarms, projectName, [d.environment, d.label, trailingName]);
      return {
        kind: "deploy_failed" as const,
        key: d.key,
        project: projectName,
        environment: d.environment || null,
        host: d.provider,
        state: d.state,
        at: d.at,
        url: d.url,
        cause: d.cause,
        logTail: d.logTail,
        inspectorUrl: d.inspectorUrl,
        commit: d.sha ? { sha: d.sha, ref: d.ref ?? null, message: d.message ?? null, agent: d.agent ?? null } : null,
        alarm: alarm ? { check: alarm.check, note: alarm.note } : null,
        source: d.cause ? `${d.provider ?? "host"} build log` : d.provider === "Vercel" ? "Vercel deployments" : "GitHub deployments",
      } satisfies DeployIncident;
    })
    .filter((incident) => matchesIncidentProject(incident.project, name) && !muteFor(mutes, incident.project, "deploy"));
  const jobIncidents = jobs.flatMap((job): JobIncident[] => {
    const issue = jobIssue(job);
    if (!issue || !jobReachesSession(job.project, name)) return [];
    const alarm = alarmFor(alarms, job.project, [job.name]);
    return [{
      kind: "job",
      name: job.name,
      project: job.project,
      status: job.status,
      issue,
      lastCheckIn: job.lastPingAt,
      lastNote: incidentOneLine(job.lastNote) || null,
      nextDue: job.nextDueAt,
      alarm: alarm ? { check: alarm.check, note: alarm.note } : null,
      url: "/app/jobs",
    }];
  });
  const pushIncidents = pushes.map(pushIncident).filter((incident) => matchesIncidentProject(incident.project, name) && !muteFor(mutes, incident.project, "deploy") && !ignored.has(incident.key));
  return {
    incidents: [...deployIncidents, ...pushIncidents, ...jobIncidents],
    checkedAt: new Date(now).toISOString(),
    repoRefreshed: refreshed === "refreshed",
    note: name
      ? "The named repo was re-read from GitHub just now (at most once a minute); Vercel is re-read when its last read is over 5 minutes old."
      : "Hosts are re-read when this is called and the last read is over 5 minutes old; name a project to re-read its repo right now.",
  };
}
