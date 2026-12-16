import { createHash } from "node:crypto";
import type { Actor } from "@/lib/actor";
import { createJobFromBody, defaultGraceMinutes } from "@/lib/checkin-create";
import { appendAudit } from "@/lib/audit";
import { schedulePeriodMinutes } from "@/lib/checkins";
import { getDb, schema } from "@/db";
import { joinSchedules, nextOfSchedules, parseSchedules, tightestSchedule } from "@/lib/schedule-list";
import { listProjects, type VercelScope } from "@/lib/providers/vercel";
import { and, eq, ne } from "drizzle-orm";

/** Every check-in an install makes carries this key prefix, so a re-install or a second run finds it again. */
export const INSTALL_REF_PREFIX = "vercel-install:";
export const MAX_INSTALL_CRONS = 500;

/** One key per project and cron path, not per install: reinstalling or running twice never makes a second job. */
export function installCronRef(projectId: string, path: string): string {
  return `${INSTALL_REF_PREFIX}${projectId}:${path}`;
}

/** Reads the project and path back out of a key, or null for any other key. */
export function parseInstallCronRef(ref: string | null): { projectId: string; path: string } | null {
  if (!ref?.startsWith(INSTALL_REF_PREFIX)) return null;
  const rest = ref.slice(INSTALL_REF_PREFIX.length);
  const split = rest.indexOf(":");
  return split > 0 ? { projectId: rest.slice(0, split), path: rest.slice(split + 1) } : null;
}

/** The one line for the end of the cron route. The private check-in URL lives in a Vercel env var, never in the code. */
export function installCronSnippet(projectId: string, path: string) {
  const suffix = createHash("sha256").update(JSON.stringify([projectId, path])).digest("hex").slice(0, 12).toUpperCase();
  const envName = `SPOOKY_CHECKIN_URL_${suffix}`;
  return { envName, snippet: `await fetch(process.env.${envName}!, { method: "POST" });` };
}

export type WatchedCron = { name: string; projectId: string; path: string; envName: string; snippet: string };
export type InstallCronResult = { crons: WatchedCron[]; incomplete: boolean; capped: boolean };

/**
 * The install token lists exactly the projects chosen at Vercel, read with the existing project and cron reader.
 * Each cron becomes one watched check-in through the shared create path, keyed by project and path.
 */
export async function watchInstalledCrons(input: { userId: string; connectionId: string; token: string; teamId: string | null; installationUserId: string; identity?: boolean }): Promise<InstallCronResult> {
  const scope: VercelScope = { kind: input.teamId ? "team" : "user", id: input.teamId ?? input.installationUserId, name: "", slug: "" };
  let listed: Awaited<ReturnType<typeof listProjects>>;
  try { listed = await listProjects(input.token, scope); }
  catch { console.error("[vercel install] project_read_failed", input.connectionId); return { crons: [], incomplete: true, capped: false }; }
  if (listed.projectsPageFailed) console.error("[vercel install] project_read_failed", input.connectionId);
  // A partial read still watches what it saw; the key makes the next run add only what is missing.
  const actor: Actor = { userId: input.userId, via: "session", scopes: ["read", "write"], label: `user:${input.userId}` };
  const result: WatchedCron[] = [];
  const seen = new Set<string>();
  let capped = false;
  for (const project of listed.projects) {
    // One job per project and path: a path on several schedules is one job that watches all of them (schedule-list.ts).
    const byPath = new Map<string, NonNullable<typeof project.schedules>>();
    for (const cron of project.schedules ?? []) byPath.set(cron.path, [...(byPath.get(cron.path) ?? []), cron]);
    for (const [path, crons] of byPath) {
      const ref = installCronRef(project.id, path);
      if (seen.has(ref)) continue;
      seen.add(ref);
      if (result.length === MAX_INSTALL_CRONS) { capped = true; continue; }
      const name = `${project.name} ${path}`.slice(0, 80);
      const cron = crons[0];
      const now = Date.now();
      const zoneOf = (c: { timeZone: string | null }) => c.timeZone ?? "UTC";
      let distinct = [...new Map(crons.map((c) => [`${c.schedule}|${zoneOf(c)}`, c])).values()];
      // A schedule that never fires cannot be watched and must not stop the install: it is left out when another one on the path fires.
      const firing = distinct.filter((c) => nextOfSchedules(c.schedule, now, zoneOf(c)) !== null);
      if (firing.length > 0) distinct = firing;
      const identity = input.identity ? { vercelProjectId: project.id, path } : {};
      // Install schedules from Vercel Schedules carry jitter: the largest adds to the grace. No jitter keeps the default as it was.
      const jitter = Math.max(0, ...crons.map((c) => c.jitterMinutes ?? 0));
      const graceFor = (periodMinutes: number) => defaultGraceMinutes(periodMinutes) + jitter;
      if (distinct.length === 1) {
        const only = distinct[0];
        const grace = jitter > 0 ? { graceMinutes: graceFor(schedulePeriodMinutes(only.schedule, zoneOf(only), now)) } : {};
        await createJobFromBody(actor, { name, project: project.name, schedule: only.schedule, timeZone: zoneOf(only), ...grace }, { externalRef: ref, vercelConnectionId: input.connectionId, ...identity });
      } else {
        const zone = zoneOf(distinct[0]);
        const stored = joinSchedules(distinct, zone);
        // The tightest schedule gives the period and the default grace; the stored list gives the due time.
        const tight = tightestSchedule(stored, zone, now);
        let inserted = true;
        const grace = jitter > 0 ? { graceMinutes: graceFor(tight.periodMinutes) } : {};
        const job = await createJobFromBody(actor, { name, project: project.name, schedule: tight.schedule, timeZone: zone, ...grace }, { externalRef: ref, vercelConnectionId: input.connectionId, unionSchedule: stored, onInserted: (x) => { inserted = x; }, ...identity });
        // An older job that kept only the first schedule is brought up to all of them, with the period and grace they imply. A retired job is left alone.
        // A run that is already late stays late.
        if (!inserted && job.status !== "retired" && job.schedule !== stored && job.schedule && parseSchedules(stored, zone).some((p) => p.schedule === job.schedule)) {
          const periodMinutes = schedulePeriodMinutes(stored, zone, now);
          // A grace that was the default for the old period gets the default for the new one. A grace a person set stays, but never as long as the period.
          const graceMinutes = job.graceMinutes === graceFor(job.periodMinutes) ? graceFor(periodMinutes)
            : Math.min(Math.max(job.graceMinutes, graceFor(periodMinutes)), Math.max(graceFor(periodMinutes), periodMinutes - 1));
          const nextDueAt = job.nextDueAt && Date.parse(job.nextDueAt) < now ? new Date(job.nextDueAt) : new Date(nextOfSchedules(stored, now, zone) ?? now + periodMinutes * 60_000);
          await getDb().update(schema.checkinJobs).set({ schedule: stored, periodMinutes, graceMinutes, nextDueAt, scheduleChangedAt: new Date(now), updatedAt: new Date(now) })
            .where(and(eq(schema.checkinJobs.id, job.id), eq(schema.checkinJobs.userId, input.userId), ne(schema.checkinJobs.status, "retired"))).returning({ id: schema.checkinJobs.id });
          await appendAudit({ actor: actor.label, userId: input.userId, action: "checkin.updated", target: `checkin:${job.id}`, before: { schedule: job.schedule }, after: { schedule: stored } });
        }
      }
      result.push({ name, projectId: project.id, path, ...installCronSnippet(project.id, path) });
    }
  }
  const incomplete = listed.truncated || listed.schedulesRefused || (listed.projects.length > 0 && !listed.schedulesRead) || listed.projects.some((project) => project.schedulesKnown !== true);
  return { crons: result, incomplete, capped };
}
