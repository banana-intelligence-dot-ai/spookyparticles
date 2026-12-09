import type { Incident } from "./incidents-core";

export const FRESH_MS = 3 * 60_000;

export type FixVerdict = "fixed" | "still_broken" | "waiting_on_run" | "checking" | "unknown_project";
export type FixCheck = {
  project: string;
  verdict: FixVerdict;
  message: string;
  readAt: string | null;
  retryAfterSeconds: number | null;
  open: Incident[];
  checkedAt: string;
};
export type Building = { name: string; at: string | null };

const ago = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 90 ? `${seconds} seconds ago` : `${Math.round(seconds / 60)} minutes ago`;
};

/** Pure: the answer from what Spooky last read. */
export function fixVerdict(input: {
  project: string;
  known: boolean;
  incidents: Incident[];
  building: Building[];
  readAt: string | null;
  now: number;
}): Omit<FixCheck, "checkedAt"> {
  const { project, known, incidents, building, readAt, now } = input;
  const base = { project, readAt, open: incidents };
  if (!known && !incidents.length) {
    return { ...base, verdict: "unknown_project", retryAfterSeconds: null, message: `Spooky has no deploys or jobs for "${project}". Use the GitHub owner/repo or the Vercel project name.` };
  }
  if (readAt && now - Date.parse(readAt) > FRESH_MS) {
    return { ...base, verdict: "checking", retryAfterSeconds: 60, message: `Spooky last read production ${ago(now - Date.parse(readAt))} and is reading it again now. Ask again in about a minute.` };
  }
  if (building.length) {
    return { ...base, verdict: "checking", retryAfterSeconds: 60, message: `A deploy is still building (${building[0].name}). Ask again when it finishes.` };
  }
  const missing = incidents.find((incident) => incident.kind === "push_not_deployed");
  if (missing?.kind === "push_not_deployed") return { ...base, verdict: "still_broken", retryAfterSeconds: null, message: `Not fixed yet. Vercel has no deployment for ${missing.commit.sha.slice(0, 7)} on ${project}.` };
  const deploys = incidents.filter((incident) => incident.kind === "deploy_failed");
  if (deploys.length) {
    const first = deploys[0];
    const cause = first.kind === "deploy_failed" && first.cause ? `: ${first.cause}` : "";
    return { ...base, verdict: "still_broken", retryAfterSeconds: null, message: `Not fixed yet. Production still shows ${deploys.length === 1 ? "a failed deploy" : `${deploys.length} failed deploys`} for ${project}${cause}.` };
  }
  const jobs = incidents.filter((incident) => incident.kind === "job");
  if (jobs.length) {
    const job = jobs[0];
    const due = job.kind === "job" && job.nextDue ? ` Next run is due ${new Date(job.nextDue).toISOString()}.` : "";
    return { ...base, verdict: "waiting_on_run", retryAfterSeconds: null, message: `Deploys look healthy. ${job.kind === "job" ? job.name : "A job"} has not checked in OK since it broke, so Spooky marks it fixed when it next runs.${due}` };
  }
  const read = readAt ? ` Spooky read production ${ago(now - Date.parse(readAt))}.` : "";
  return { ...base, verdict: "fixed", retryAfterSeconds: null, message: `Fixed. Nothing is broken for ${project}.${read}` };
}

/** Plain text for a terminal or a hook. */
export function formatFixCheckText(check: FixCheck): string {
  const lines = [`Spooky fix check for ${check.project}: ${check.verdict.replace(/_/g, " ")}`, check.message];
  for (const incident of check.open.slice(0, 5)) {
    lines.push(incident.kind === "deploy_failed"
      ? `- deploy failed (${incident.environment ?? "?"}) at ${incident.at ?? "?"}${incident.cause ? `: ${incident.cause}` : ""}`
      : incident.kind === "push_not_deployed"
        ? `- push not deployed: ${incident.commit.sha.slice(0, 7)} at ${incident.commit.at}`
        : `- job ${incident.name}: ${incident.issue.replace(/_/g, " ")}`);
  }
  return lines.join("\n") + "\n";
}
