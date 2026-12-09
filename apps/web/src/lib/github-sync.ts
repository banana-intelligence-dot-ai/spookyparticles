/**
 * The per-repo GitHub sync, as plain functions: repo node, latest deployment per
 * environment, the newest run of each Actions workflow, and the alert for a fresh failure.
 * Shared by the inventory step (src/workflows/steps/github.ts) and by the on-demand refresh
 * an agent triggers after a push (src/lib/github-refresh.ts). Kept out of the steps file so
 * the workflow bundle never pulls Node-only modules (posthog-node) into its sandbox.
 */
import { and, eq, like, sql } from "drizzle-orm";
import { RetryableError } from "workflow";
import { getDb, schema } from "@/db";
import { notifyDeployFailed } from "@/lib/alerts/deploy-failed";
import { upsertEdge, upsertNode } from "@/lib/graph";
import { actionsTailAndCause, failingStep, GITHUB_BILLING_CAUSE, githubBillingBlocked, latestRunPerWorkflow, looksLikeDeploy, sourceDisabled, stateOfRun, type WorkflowAnnotation, type WorkflowDef, type WorkflowJob, type WorkflowRun } from "@/lib/providers/github-actions";
import { GITHUB_API, githubHeaders } from "@/lib/providers/github-app";
import { providerOf } from "@/lib/hosts";
import type { ProductionDeployment } from "@/lib/move-home";
import { recordProductionMove } from "@/lib/move-home-record";
import { agentFromCommit } from "@/lib/commit-agent";
import { alarmFor, alarmsFor } from "@/lib/alarms";

export type RepoRef = {
  id: number;
  fullName: string;
  private: boolean;
  archived: boolean;
  htmlUrl: string;
  pushedAt: string | null;
  defaultBranch: string;
  language: string | null;
};

export type GhResult<T> = { data: T; hasNext: boolean; rateRemaining: number | null; status: number };

/** Statuses that mean "nothing here" for a repo's deployments, not a failure. */
export const EMPTY_STATUSES = new Set([404, 409]);

export async function gh<T>(token: string, path: string, opts: { emptyOn?: Set<number>; empty?: T } = {}): Promise<GhResult<T>> {
  const res = await fetch(`${GITHUB_API}${path}`, { headers: githubHeaders(token) });
  const remainingHeader = res.headers.get("x-ratelimit-remaining");
  const rateRemaining = remainingHeader === null ? null : Number(remainingHeader);
  if (res.status === 403 || res.status === 429) {
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const retryAfter = Number(res.headers.get("retry-after"));
    const waitMs = retryAfter ? retryAfter * 1000 : reset ? Math.max(1000, reset * 1000 - Date.now()) : 60_000;
    // Secondary limits and an exhausted primary limit: wait and retry this step.
    if (remainingHeader === "0" || res.status === 429 || retryAfter) {
      throw new RetryableError("github rate limited", { retryAfter: waitMs });
    }
  }
  if (opts.emptyOn?.has(res.status) && opts.empty !== undefined) {
    return { data: opts.empty, hasNext: false, rateRemaining, status: res.status };
  }
  if (!res.ok) throw new Error(`github ${path.split("?")[0]} ${res.status}`);
  const link = res.headers.get("link") ?? "";
  return { data: (await res.json()) as T, hasNext: /rel="next"/.test(link), rateRemaining, status: res.status };
}


type Deployment = { id: number; environment: string; sha: string; ref: string; created_at: string; creator?: { login?: string } | null };
type DeploymentStatus = { state: string; environment_url?: string; target_url?: string; created_at: string };

/**
 * The repo sync itself, with a token in hand: shared by the inventory step above and by the
 * on-demand refresh an agent triggers after a push (src/lib/github-refresh.ts).
 */
export async function syncRepoWith(t: string, input: { userId: string; accountNodeId: string; repo: RepoRef; readHead?: boolean }) {
  const { repo, userId } = input;
  const at = new Date().toISOString();
  const externalKey = `github:repo:${repo.id}`;
  const [prior] = await getDb().select({ id: schema.nodes.id, attributes: schema.nodes.attributes }).from(schema.nodes)
    .where(and(eq(schema.nodes.userId, userId), eq(schema.nodes.kind, "repo"), eq(schema.nodes.externalKey, externalKey))).limit(1);
  let priorHost = typeof prior?.attributes.productionHost === "string" ? prior.attributes.productionHost : null;
  if (prior && !priorHost) {
    const old = await getDb().select({ node: schema.nodes }).from(schema.edges)
      .innerJoin(schema.nodes, eq(schema.edges.toNodeId, schema.nodes.id))
      .where(and(eq(schema.edges.userId, userId), eq(schema.edges.fromNodeId, prior.id), eq(schema.edges.kind, "deploys")));
    priorHost = old.map(({ node }) => {
      const a = node.attributes;
      const url = typeof a.url === "string" ? a.url : null;
      const creator = typeof a.creator === "string" ? a.creator : null;
      return { environment: String(a.environment ?? ""), state: node.status, provider: providerOf(url, creator), at: node.lastActivityAt?.toISOString() ?? null };
    }).filter((d) => d.environment.toLowerCase() === "production" && d.state === "success" && d.provider && d.provider !== "Vercel" && d.provider !== "GitHub Actions")
      .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))[0]?.provider ?? null;
  }
  const attributes: Record<string, unknown> = { ...prior?.attributes, url: repo.htmlUrl, private: repo.private, default_branch: repo.defaultBranch, language: repo.language };
  if (priorHost && priorHost !== "Vercel" && !attributes.productionHost) attributes.productionHost = priorHost;

  const repoNodeId = await upsertNode({
    userId,
    kind: "repo",
    externalKey,
    name: repo.fullName,
    attributes,
    status: repo.archived ? "archived" : "active",
    lastActivityAt: repo.pushedAt ? new Date(repo.pushedAt) : null,
  });
  await upsertEdge({
    userId,
    fromNodeId: input.accountNodeId,
    toNodeId: repoNodeId,
    kind: "owns",
    confidence: 1,
    provenance: { source: "github", call: "GET /installation/repositories", at },
  });

  // First page only (newest 100). Enough to find the live environments.
  const [owner, name] = repo.fullName.split("/");
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const call = `GET /repos/${owner}/${name}/deployments`;
  const list = await gh<Deployment[]>(t, `${base}/deployments?per_page=100`, { emptyOn: EMPTY_STATUSES, empty: [] });
  let rateRemaining = list.rateRemaining;
  // This is best effort: an empty repo or missing commit permission must not stop inventory.
  if (input.readHead === true && repo.defaultBranch) {
    try {
      const head = await gh<{ sha: string; commit?: { committer?: { date?: string | null } | null; message?: string | null } }>(t, `${base}/commits/${encodeURIComponent(repo.defaultBranch)}`, { emptyOn: new Set([403, 404, 409]), empty: { sha: "" } });
      if (head.data.sha && head.data.commit?.committer?.date) {
        await getDb().update(schema.nodes).set({ attributes: sqlMergeAttr({ head_sha: head.data.sha, head_at: head.data.commit.committer.date, head_message: head.data.commit.message?.split("\n")[0].slice(0, 120) ?? null }) }).where(eq(schema.nodes.id, repoNodeId));
      }
      rateRemaining = head.rateRemaining ?? rateRemaining;
    } catch { /* A head read is optional. */ }
  }
  const latestByEnv = new Map<string, Deployment>();
  const observedProduction: ProductionDeployment[] = [];
  for (const d of list.data) {
    const cur = latestByEnv.get(d.environment);
    if (!cur || d.created_at > cur.created_at) latestByEnv.set(d.environment, d);
  }

  for (const d of latestByEnv.values()) {
    const st = await gh<DeploymentStatus[]>(t, `${base}/deployments/${d.id}/statuses?per_page=1`, {
      emptyOn: EMPTY_STATUSES,
      empty: [],
    });
    rateRemaining = st.rateRemaining ?? rateRemaining;
    const s = st.data[0];
    if (d.environment.toLowerCase() === "production") observedProduction.push({ environment: d.environment, state: s?.state ?? null, provider: providerOf(s?.environment_url || s?.target_url || null, d.creator?.login ?? null), at: s?.created_at ?? d.created_at });
    const depNodeId = await upsertNode({
      userId,
      kind: "deployment",
      externalKey: `github:deployment:${repo.id}:${d.environment}`,
      name: `${repo.fullName} (${d.environment})`,
      attributes: {
        environment: d.environment,
        url: s?.environment_url || s?.target_url || null,
        sha: d.sha,
        ref: d.ref,
        deployment_id: d.id,
        // Who created the deployment on GitHub: a host's bot (vercel[bot], netlify[bot]) names the host even behind a custom domain.
        creator: d.creator?.login ?? null,
        state: s?.state ?? null,
      },
      status: s?.state ?? null,
      lastActivityAt: new Date(s?.created_at ?? d.created_at),
    });
    await upsertEdge({
      userId,
      fromNodeId: repoNodeId,
      toNodeId: depNodeId,
      kind: "deploys",
      confidence: 1,
      provenance: { source: "github", call, at },
    });
  }
  await recordProductionMove({ userId, nodeId: repoNodeId, attributes, deployments: observedProduction });
  const actions = await syncActionsWith(t, { userId, repoNodeId, repo, call });
  rateRemaining = actions.rateRemaining ?? rateRemaining;
  return { environments: latestByEnv.size, rateRemaining };
}

/**
 * GitHub Actions: the newest run of each workflow on the default branch becomes a deployment
 * node (creator github-actions), so a failed deploy workflow shows on Today, in incidents and
 * in the alert email like any other failed deploy. A failed run also carries the failing job,
 * step and the tail of that job's log. Without the Actions: read permission the API answers
 * 403 and the repo is marked so the Connections page can ask for the permission.
 */
export async function syncActionsWith(t: string, input: { userId: string; repoNodeId: string; repo: RepoRef; call: string }) {
  const { userId, repo } = input;
  const [owner, name] = repo.fullName.split("/");
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const at = new Date().toISOString();
  let rateRemaining: number | null = null;
  let runsRes: GhResult<{ workflow_runs: WorkflowRun[] }>;
  try {
    runsRes = await gh<{ workflow_runs: WorkflowRun[] }>(t, `${base}/actions/runs?per_page=30&exclude_pull_requests=true`, { emptyOn: new Set([404, 409]), empty: { workflow_runs: [] } });
  } catch (err) {
    // 403: the install has not approved Actions: read. Remember that, say nothing else.
    if (/ 403$/.test((err as Error).message)) {
      await getDb().update(schema.nodes).set({ attributes: sqlMergeAttr({ actions_read: false }) }).where(eq(schema.nodes.id, input.repoNodeId));
      return { runs: 0, rateRemaining: null };
    }
    throw err;
  }
  rateRemaining = runsRes.rateRemaining;
  let workflowStates = new Map<string, string>();
  try {
    const workflowsRes = await gh<{ workflows: WorkflowDef[] }>(t, `${base}/actions/workflows?per_page=100`, { emptyOn: EMPTY_STATUSES, empty: { workflows: [] } });
    workflowStates = new Map(workflowsRes.data.workflows.map((workflow) => [workflow.path, workflow.state]));
    rateRemaining = smallerRateRemaining(rateRemaining, workflowsRes.rateRemaining);
  } catch (err) {
    if (err instanceof RetryableError) throw err;
  }
  const latest = latestRunPerWorkflow(runsRes.data.workflow_runs, repo.defaultBranch);
  const alarms = await alarmsFor(userId);
  const workflowPrefix = `github:workflow:${repo.id}:`;
  const upserted = new Set<string>();
  for (const run of latest) {
    const workflowState = workflowStates.get(run.path);
    const disabled = sourceDisabled(workflowState);
    const state = disabled ? "disabled" : stateOfRun(run);
    const externalKey = `${workflowPrefix}${run.path}`;
    upserted.add(externalKey);
    const label = run.name ?? run.path.split("/").pop() ?? "workflow";
    const alarm = alarmFor(alarms, repo.fullName, [label, run.path]);
    let priorWorkflow: { attributes: Record<string, unknown>; status: string | null } | undefined;
    if (state === "failure" || workflowState === "disabled_inactivity") {
      [priorWorkflow] = await getDb().select({ attributes: schema.nodes.attributes, status: schema.nodes.status }).from(schema.nodes)
        .where(and(eq(schema.nodes.userId, userId), eq(schema.nodes.kind, "deployment"), eq(schema.nodes.externalKey, externalKey))).limit(1);
    }
    const priorAttributes = priorWorkflow?.attributes as Record<string, unknown> | undefined;
    if (workflowState === "disabled_inactivity" && priorAttributes?.workflow_state !== "disabled_inactivity") {
      await notifyWorkflowInactivityDisabled(userId, repo.fullName, label, String(run.id), at, run.html_url);
    }
    let logFacts: Record<string, unknown> = {};
    if (state === "failure") {
      const p = priorAttributes;
      if (p && p.run_id === run.id && Array.isArray(p.log_tail)) {
        logFacts = { log_tail: p.log_tail, cause: p.cause ?? null, failed_job: p.failed_job ?? null, failed_step: p.failed_step ?? null, log_read_at: p.log_read_at ?? at };
      } else {
        logFacts = await readFailure(t, base, run, at);
        rateRemaining = smallerRateRemaining(rateRemaining, logFacts.rate_remaining as number | null);
        delete logFacts.rate_remaining;
        const fresh = Date.now() - Date.parse(run.updated_at) < 24 * 60 * 60 * 1000;
        if (fresh) {
          await notifyDeployFailed(userId, {
            deploymentId: `gha-${run.id}`,
            project: repo.fullName,
            environment: looksLikeDeploy(run) ? "production" : "preview",
            host: `GitHub Actions (${label})`,
            at: run.updated_at,
            cause: (logFacts.cause as string | null) ?? null,
            logTail: (logFacts.log_tail as string[]) ?? [],
            inspectorUrl: run.html_url,
            url: null,
            alarm: alarm ? { check: alarm.check, note: alarm.note } : null,
          });
        }
      }
    }
    const commitAgent = agentFromCommit(run.head_commit?.message ?? null);
    const depNodeId = await upsertNode({
      userId,
      kind: "deployment",
      externalKey,
      name: `${repo.fullName} (${label})`,
      attributes: {
        environment: label,
        workflow: true,
        deploy_workflow: looksLikeDeploy(run),
        workflow_path: run.path,
        url: null,
        state,
        ...(disabled ? { workflow_state: workflowState } : {}),
        conclusion: run.conclusion,
        creator: "github-actions",
        provider: "GitHub Actions",
        run_id: run.id,
        event: run.event,
        inspector_url: run.html_url,
        commit_sha: run.head_sha,
        commit_ref: run.head_branch,
        commit_message: run.head_commit?.message ? run.head_commit.message.split("\n")[0].slice(0, 120) : null,
        commit_agent: commitAgent?.agent ?? null,
        commit_agent_model: commitAgent?.model ?? null,
        commit_session: commitAgent?.session ?? null,
        ...logFacts,
      },
      status: state,
      lastActivityAt: new Date(run.updated_at || run.created_at),
    });
    await upsertEdge({ userId, fromNodeId: input.repoNodeId, toNodeId: depNodeId, kind: "deploys", confidence: 1, provenance: { source: "github", call: `GET ${owner}/${name}/actions/runs`, at } });
  }
  const priorWorkflows = await getDb().select({ id: schema.nodes.id, externalKey: schema.nodes.externalKey, name: schema.nodes.name, attributes: schema.nodes.attributes, status: schema.nodes.status }).from(schema.nodes)
    .where(and(eq(schema.nodes.userId, userId), eq(schema.nodes.kind, "deployment"), like(schema.nodes.externalKey, `${workflowPrefix}%`)));
  for (const node of priorWorkflows) {
    if (upserted.has(node.externalKey)) continue;
    const workflowState = workflowStates.get(node.externalKey.slice(workflowPrefix.length));
    if (!sourceDisabled(workflowState)) continue;
    const attributes = node.attributes as Record<string, unknown>;
    if (workflowState === "disabled_inactivity" && attributes.workflow_state !== "disabled_inactivity") {
      const label = typeof attributes.environment === "string" ? attributes.environment : node.name.match(/\(([^()]*)\)\s*$/)?.[1] ?? "workflow";
      const alertId = typeof attributes.run_id === "number" || typeof attributes.run_id === "string" ? String(attributes.run_id) : node.id;
      await notifyWorkflowInactivityDisabled(userId, repo.fullName, label, alertId, at, typeof attributes.inspector_url === "string" ? attributes.inspector_url : null);
    }
    if (node.status === "disabled" && attributes.workflow_state === workflowState) continue;
    await getDb().update(schema.nodes).set({ status: "disabled", attributes: sqlMergeAttr({ state: "disabled", workflow_state: workflowState }) }).where(eq(schema.nodes.id, node.id));
  }
  await getDb().update(schema.nodes).set({ attributes: sqlMergeAttr({ actions_read: true }) }).where(eq(schema.nodes.id, input.repoNodeId));
  return { runs: latest.length, rateRemaining };
}

const INACTIVITY_NOTE = "In public repos, GitHub stops scheduled workflows after 60 days without repo activity. Turn it back on in the Actions tab, or push a commit.";

async function notifyWorkflowInactivityDisabled(userId: string, repo: string, label: string, alertId: string, at: string, inspectorUrl: string | null) {
  await notifyDeployFailed(userId, {
    deploymentId: `gha-inactivity-${alertId}`,
    project: repo,
    environment: "preview",
    host: `GitHub Actions (${label})`,
    at,
    cause: null,
    logTail: [],
    inspectorUrl,
    url: null,
    notice: {
      subject: `${repo} (${label}): GitHub turned off this scheduled job`,
      note: INACTIVITY_NOTE,
    },
  });
}

function smallerRateRemaining(current: number | null, next: number | null): number | null {
  if (current === null) return next;
  if (next === null) return current;
  return Math.min(current, next);
}

/** The failing job, its failing step and the tail of its log. Calls are bounded. */
async function readFailure(t: string, base: string, run: WorkflowRun, at: string): Promise<Record<string, unknown>> {
  try {
    const jobs = await gh<{ jobs: WorkflowJob[] }>(t, `${base}/actions/runs/${run.id}/jobs?per_page=50`, { emptyOn: new Set([404]), empty: { jobs: [] } });
    const f = failingStep(jobs.data.jobs);
    if (!f) return { log_tail: [], cause: null, failed_job: null, failed_step: null, log_read_at: at, rate_remaining: jobs.rateRemaining };
    let rateRemaining = jobs.rateRemaining;
    const annotations = [...(f.job.annotations ?? [])];
    const startupFailure = run.conclusion === "startup_failure" || f.job.conclusion === "startup_failure" || !f.job.steps?.length;
    if (startupFailure && !githubBillingBlocked(billingLines(f.job, annotations))) {
      const checkRunId = githubCheckRunId(f.job.check_run_url);
      if (checkRunId) {
        try {
          const annotationsRes = await gh<WorkflowAnnotation[]>(t, `${base}/check-runs/${encodeURIComponent(checkRunId)}/annotations?per_page=100`, { emptyOn: new Set([403, 404]), empty: [] });
          annotations.push(...annotationsRes.data);
          rateRemaining = smallerRateRemaining(rateRemaining, annotationsRes.rateRemaining);
        } catch (err) {
          if (err instanceof RetryableError) throw err;
        }
      }
    }
    if (startupFailure && githubBillingBlocked(billingLines(f.job, annotations))) {
      return { log_tail: [], cause: GITHUB_BILLING_CAUSE, failed_job: f.job.name, failed_step: f.step, log_read_at: at, rate_remaining: rateRemaining };
    }
    // The logs endpoint redirects to a short-lived URL; fetch follows it. Read at most the last 64 KB.
    const res = await fetch(`${GITHUB_API}${base}/actions/jobs/${f.job.id}/logs`, { headers: githubHeaders(t), redirect: "follow" });
    const text = res.ok ? await res.text() : "";
    const { tail, cause } = actionsTailAndCause(text, f.step);
    return { log_tail: tail, cause: startupFailure && githubBillingBlocked([text]) ? GITHUB_BILLING_CAUSE : cause, failed_job: f.job.name, failed_step: f.step, log_read_at: at, rate_remaining: rateRemaining };
  } catch (err) {
    if (err instanceof RetryableError) throw err;
    return { log_tail: [], cause: null, failed_job: null, failed_step: null, log_read_at: at, rate_remaining: null };
  }
}

function billingLines(job: WorkflowJob, annotations: WorkflowAnnotation[]): (string | null | undefined)[] {
  return [job.message, ...annotations.flatMap((annotation) => [annotation.title, annotation.message, annotation.raw_details])];
}

function githubCheckRunId(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.origin !== GITHUB_API) return null;
    return url.pathname.match(/\/check-runs\/(\d+)$/)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** attributes = attributes || patch, in SQL, so one flag can change without rewriting the node. */
function sqlMergeAttr(patch: Record<string, unknown>) {
  return sql`${schema.nodes.attributes} || ${JSON.stringify(patch)}::jsonb`;
}
