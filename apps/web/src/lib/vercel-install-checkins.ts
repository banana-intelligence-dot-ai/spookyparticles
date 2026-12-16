import { createHash } from "node:crypto";
import type { Actor } from "@/lib/actor";
import { createJobFromBody } from "@/lib/checkin-create";
import { listProjects, type VercelScope } from "@/lib/providers/vercel";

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
  for (const project of listed.projects) for (const cron of project.schedules ?? []) {
    const ref = installCronRef(project.id, cron.path);
    if (seen.has(ref)) continue;
    seen.add(ref);
    if (result.length === MAX_INSTALL_CRONS) { capped = true; continue; }
    const name = `${project.name} ${cron.path}`.slice(0, 80);
    await createJobFromBody(actor, { name, project: project.name, schedule: cron.schedule, timeZone: cron.timeZone ?? "UTC" }, { externalRef: ref, vercelConnectionId: input.connectionId, ...(input.identity ? { vercelProjectId: project.id, path: cron.path } : {}) });
    result.push({ name, projectId: project.id, path: cron.path, ...installCronSnippet(project.id, cron.path) });
  }
  const incomplete = listed.truncated || listed.schedulesRefused || (listed.projects.length > 0 && !listed.schedulesRead) || listed.projects.some((project) => project.schedulesKnown !== true);
  return { crons: result, incomplete, capped };
}
