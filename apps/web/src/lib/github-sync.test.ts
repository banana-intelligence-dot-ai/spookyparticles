import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  alarmsFor: vi.fn(),
  getDb: vi.fn(),
  notifyDeployFailed: vi.fn(),
  upsertEdge: vi.fn(),
  upsertNode: vi.fn(),
}));

vi.mock("@/db", async (original) => ({ ...await original(), getDb: mocks.getDb }));
vi.mock("@/lib/alerts/deploy-failed", () => ({ notifyDeployFailed: mocks.notifyDeployFailed }));
vi.mock("@/lib/graph", () => ({ upsertEdge: mocks.upsertEdge, upsertNode: mocks.upsertNode }));
vi.mock("@/lib/alarms", () => ({ alarmFor: () => null, alarmsFor: mocks.alarmsFor }));

import { syncActionsWith, type RepoRef } from "./github-sync";

const repo: RepoRef = {
  id: 7,
  fullName: "owner/nightly",
  private: true,
  archived: false,
  htmlUrl: "https://github.com/owner/nightly",
  pushedAt: "2026-11-28T08:00:00Z",
  defaultBranch: "main",
  language: "TypeScript",
};

const scheduledRun = (conclusion: string) => ({
  id: 42,
  name: "Nightly build",
  path: ".github/workflows/nightly.yml",
  head_branch: "main",
  head_sha: "abcdef123456",
  event: "schedule",
  status: "completed",
  conclusion,
  created_at: "2026-11-28T08:00:00Z",
  updated_at: "2026-11-28T08:05:00Z",
  html_url: "https://github.com/owner/nightly/actions/runs/42",
  head_commit: { message: "Run nightly build" },
});

let priorWorkflow: { attributes: Record<string, unknown>; status: string | null } | undefined;

function dbStub() {
  const query = (fields?: Record<string, unknown>) => {
    const chain = {
      from: vi.fn(),
      where: vi.fn(),
      limit: vi.fn().mockImplementation(async () => fields && "attributes" in fields && priorWorkflow ? [priorWorkflow] : []),
      then: (resolve: (value: never[]) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve([]).then(resolve, reject),
    };
    chain.from.mockReturnValue(chain);
    chain.where.mockReturnValue(chain);
    return chain;
  };
  return {
    select: vi.fn(query),
    update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn().mockResolvedValue([]) })) })),
  };
}

function json(data: unknown): Response {
  return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": "4990" } });
}

function githubFetch(run: ReturnType<typeof scheduledRun>, jobs: unknown[] = [], annotations: unknown[] = [], workflowState = "active") {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/actions/runs?")) return json({ workflow_runs: [run] });
    if (url.includes("/actions/workflows?")) return json({ workflows: [{ path: run.path, state: workflowState }] });
    if (url.includes("/actions/runs/42/jobs?")) return json({ jobs });
    if (url.includes("/check-runs/9001/annotations?")) return json(annotations);
    if (url.includes("/actions/jobs/")) return new Response("Error: build failed", { status: 200 });
    throw new Error(`unexpected GitHub request: ${url}`);
  });
}

describe("scheduled GitHub Actions runs", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-28T08:10:00Z"));
    mocks.getDb.mockReturnValue(dbStub());
    priorWorkflow = undefined;
    mocks.alarmsFor.mockResolvedValue([]);
    mocks.notifyDeployFailed.mockResolvedValue("sent");
    mocks.upsertNode.mockImplementation(async (input: { externalKey: string; attributes?: Record<string, unknown>; status?: string | null }) => {
      if (input.externalKey.startsWith("github:workflow:")) priorWorkflow = { attributes: input.attributes ?? {}, status: input.status ?? null };
      return "deployment-node";
    });
    mocks.upsertEdge.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("opens an incident and pages for a failed scheduled run", async () => {
    vi.stubGlobal("fetch", githubFetch(scheduledRun("failure"), [{
      id: 81,
      name: "build",
      status: "completed",
      conclusion: "failure",
      html_url: null,
      steps: [{ name: "Build", status: "completed", conclusion: "failure", number: 1 }],
    }]));

    await syncActionsWith("token", { userId: "user-1", repoNodeId: "repo-node", repo, call: "GET deployments" });

    expect(mocks.upsertNode).toHaveBeenCalledWith(expect.objectContaining({ kind: "deployment", status: "failure" }));
    expect(mocks.notifyDeployFailed).toHaveBeenCalledWith("user-1", expect.objectContaining({ deploymentId: "gha-42", project: "owner/nightly" }));
  });

  it("uses the billing note when GitHub blocks a no-step run", async () => {
    vi.stubGlobal("fetch", githubFetch(scheduledRun("startup_failure"), [{
      id: 82,
      name: "build",
      status: "completed",
      conclusion: "startup_failure",
      html_url: null,
      check_run_url: "https://api.github.com/repos/owner/nightly/check-runs/9001",
      steps: [],
    }], [{ message: "The job was not started because recent account payments have failed or your spending limit needs to be increased." }]));

    await syncActionsWith("token", { userId: "user-1", repoNodeId: "repo-node", repo, call: "GET deployments" });

    const note = "GitHub did not start this run: billing. Check Actions billing or spending limit.";
    expect(mocks.notifyDeployFailed).toHaveBeenCalledWith("user-1", expect.objectContaining({ cause: note }));
    expect(mocks.upsertNode).toHaveBeenCalledWith(expect.objectContaining({ attributes: expect.objectContaining({ cause: note }), status: "failure" }));
  });

  it("does not alert for a successful scheduled run", async () => {
    vi.stubGlobal("fetch", githubFetch(scheduledRun("success")));

    await syncActionsWith("token", { userId: "user-1", repoNodeId: "repo-node", repo, call: "GET deployments" });

    expect(mocks.upsertNode).toHaveBeenCalledWith(expect.objectContaining({ kind: "deployment", status: "success" }));
    expect(mocks.notifyDeployFailed).not.toHaveBeenCalled();
  });

  it("alerts once when GitHub disables a workflow for inactivity", async () => {
    vi.stubGlobal("fetch", githubFetch(scheduledRun("success"), [], [], "disabled_inactivity"));

    await syncActionsWith("token", { userId: "user-1", repoNodeId: "repo-node", repo, call: "GET deployments" });
    await syncActionsWith("token", { userId: "user-1", repoNodeId: "repo-node", repo, call: "GET deployments" });

    expect(mocks.notifyDeployFailed).toHaveBeenCalledTimes(1);
    expect(mocks.notifyDeployFailed).toHaveBeenCalledWith("user-1", expect.objectContaining({
      deploymentId: "gha-inactivity-42",
      notice: {
        subject: "owner/nightly (Nightly build): GitHub turned off this scheduled job",
        note: "In public repos, GitHub stops scheduled workflows after 60 days without repo activity. Turn it back on in the Actions tab, or push a commit.",
      },
    }));
    expect(mocks.upsertNode).toHaveBeenLastCalledWith(expect.objectContaining({
      attributes: expect.objectContaining({ workflow_state: "disabled_inactivity" }),
      status: "disabled",
    }));
  });

  it("stays quiet and closes the incident when a workflow is disabled manually", async () => {
    vi.stubGlobal("fetch", githubFetch(scheduledRun("failure"), [], [], "disabled_manually"));

    await syncActionsWith("token", { userId: "user-1", repoNodeId: "repo-node", repo, call: "GET deployments" });

    expect(mocks.notifyDeployFailed).not.toHaveBeenCalled();
    expect(mocks.upsertNode).toHaveBeenCalledWith(expect.objectContaining({
      attributes: expect.objectContaining({ workflow_state: "disabled_manually" }),
      status: "disabled",
    }));
  });
});
