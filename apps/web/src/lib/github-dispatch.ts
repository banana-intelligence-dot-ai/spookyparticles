/** Start a workflow in a repo through the user's connected GitHub installation. No token enters a result, event, or log. */
import { getInstallationToken } from "@/lib/connections";
import { locateRepo } from "@/lib/github-refresh";

export const REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
/** forbidden: GitHub answered 403, so the App lacks Actions write on the repo. */
export type DispatchResult = { ok: boolean; reason?: string; forbidden?: boolean };

export function dispatchReason(status: number, workflow: string): string {
  if (status === 403) return "Spooky needs permission to start Actions in this repo (Actions: write on the Spooky GitHub app).";
  if (status === 404) return `No .github/workflows/${workflow} in this repo's default branch, or Spooky can't see the repo.`;
  return `http ${status}`;
}

const forbidden = (status: number): { forbidden?: true } => (status === 403 ? { forbidden: true } : {});

/** ref: the branch or tag to run on. Omitted, the repo's default branch. */
export async function dispatchWorkflow(userId: string, repo: string, workflow: string, inputs: Record<string, string>, ref?: string): Promise<DispatchResult> {
  if (!REPO.test(repo)) return { ok: false, reason: "Invalid GitHub repository." };
  try {
    const found = await locateRepo(userId, repo);
    if (!found) return { ok: false, reason: "This repo is not connected to Spooky." };
    const token = await getInstallationToken(found.connectionId);
    const [owner, name] = repo.split("/");
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "spooky-particles" };
    const options = { headers, redirect: "error" as const, signal: AbortSignal.timeout(8_000) };
    let target = ref;
    if (!target) {
      const details = await fetch(url, options);
      if (!details.ok) return { ok: false, reason: dispatchReason(details.status, workflow), ...forbidden(details.status) };
      const data = await details.json() as { default_branch?: unknown };
      if (typeof data.default_branch !== "string" || !data.default_branch) return { ok: false, reason: "GitHub did not return a default branch." };
      target = data.default_branch;
    }
    const dispatched = await fetch(`${url}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, {
      ...options,
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ ref: target, inputs }),
    });
    return dispatched.status === 204 ? { ok: true } : { ok: false, reason: dispatchReason(dispatched.status, workflow), ...forbidden(dispatched.status) };
  } catch {
    return { ok: false, reason: "GitHub request failed." };
  }
}

export type RunInfo = { id: string; state: "running" | "success" | "failure"; createdMs: number };

type RawRun = { id?: number; status?: string; conclusion?: string | null; created_at?: string };
const toInfo = (r: RawRun): RunInfo | null => {
  if (typeof r.id !== "number") return null;
  return { id: String(r.id), createdMs: Date.parse(r.created_at ?? ""), state: r.status !== "completed" ? "running" : r.conclusion === "success" ? "success" : "failure" };
};

async function githubGet(userId: string, repo: string, path: (base: string) => string): Promise<Response | null> {
  if (!REPO.test(repo)) return null;
  const found = await locateRepo(userId, repo);
  if (!found) return null;
  const token = await getInstallationToken(found.connectionId);
  const [owner, name] = repo.split("/");
  const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  return fetch(path(base), { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "spooky-particles" }, redirect: "error", signal: AbortSignal.timeout(8_000) });
}

/** Workflow-dispatch runs of a workflow created at or after `sinceMs` (GitHub stamps seconds), oldest first. Null when unreadable. */
export async function listDispatchRuns(userId: string, repo: string, workflow: string, ref: string, sinceMs: number): Promise<RunInfo[] | null> {
  try {
    const floor = Math.floor(sinceMs / 1000) * 1000;
    const created = `${new Date(floor).toISOString().slice(0, 19)}Z`;
    const res = await githubGet(userId, repo, (base) => `${base}/actions/workflows/${encodeURIComponent(workflow)}/runs?event=workflow_dispatch&branch=${encodeURIComponent(ref)}&created=${encodeURIComponent(`>=${created}`)}&per_page=30`);
    if (!res || !res.ok) return null;
    const data = await res.json() as { workflow_runs?: RawRun[] };
    return (data.workflow_runs ?? []).map(toInfo).filter((r): r is RunInfo => r !== null && r.createdMs >= floor).sort((a, b) => a.createdMs - b.createdMs);
  } catch {
    return null;
  }
}

/** One run by id, for a row that already claimed it. */
export async function readRunById(userId: string, repo: string, runId: string): Promise<RunInfo | null> {
  if (!/^\d{1,20}$/.test(runId)) return null;
  try {
    const res = await githubGet(userId, repo, (base) => `${base}/actions/runs/${encodeURIComponent(runId)}`);
    if (!res || !res.ok) return null;
    return toInfo(await res.json() as RawRun);
  } catch {
    return null;
  }
}
