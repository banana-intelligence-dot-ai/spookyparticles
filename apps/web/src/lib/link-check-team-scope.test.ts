import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/connections", () => ({
  getAccessToken: vi.fn(async () => "connected-token"),
  listConnectionsWithSync: vi.fn(async () => [{ id: "connection-1", provider: "vercel", status: "active" }]),
}));
vi.mock("@/lib/vercel-change-gate", () => ({
  storedVercelScopes: vi.fn(async () => [{ nodeId: "team-node", scope: { kind: "team", id: "team-1", slug: "team-1", name: "Team 1" }, fingerprint: null }]),
}));
vi.mock("@/lib/providers/vercel", () => ({
  identifyToken: vi.fn(async () => ({ scopes: [{ kind: "team", id: "team-1", slug: "team-1", name: "Team 1" }] })),
  teamQuery: vi.fn((scope: { id: string }) => ({ teamId: scope.id })),
  vercelGet: vi.fn(),
  VercelApiError: class VercelApiError extends Error {
    constructor(public status: number, public path: string) { super(`Vercel ${path} ${status}`); }
  },
}));

import type { AgentViewDeps, Fetched } from "./agent-view";
import { linkCheckFor } from "./link-check";
import { identifyToken, teamQuery, vercelGet, VercelApiError } from "./providers/vercel";

const aliasHost = "custom.example";
const deploymentHost = "preview-abc.vercel.app";
const branchAliasHost = "my-app-git-main-team.vercel.app";
const projectId = "prj_123";
const aliasRecord = {
  alias: aliasHost,
  projectId,
  uid: "alias_123",
  created: "2026-12-01T00:00:00.000Z",
  createdAt: 1_796_083_200_000,
  updatedAt: 1_796_083_200_000,
  deploymentId: "dpl_123",
};

function site(): AgentViewDeps & { get: ReturnType<typeof vi.fn>; resolve: ReturnType<typeof vi.fn> } {
  return {
    resolve: vi.fn(async () => [{ address: "76.76.21.21", family: 4 }]),
    get: vi.fn(async (): Promise<Fetched> => ({
      status: 200,
      type: "text/html",
      body: "<html><body>Build 54</body></html>",
      capped: false,
    })),
  };
}

function setResponses(options: { alias?: unknown; project?: unknown; domain?: unknown; deployment?: unknown } = {}) {
  vi.mocked(vercelGet).mockImplementation(async (_token, path) => {
    if (path === `/v4/aliases/${aliasHost}` || path === `/v4/aliases/${deploymentHost}` || path === `/v4/aliases/${branchAliasHost}`) {
      if (options.alias instanceof Error) throw options.alias;
      return (options.alias ?? aliasRecord) as never;
    }
    if (path === `/v13/deployments/${deploymentHost}`) {
      if (options.deployment instanceof Error) throw options.deployment;
      return (options.deployment ?? { id: "dpl_123", url: deploymentHost, projectId }) as never;
    }
    if (path === `/v9/projects/${projectId}/domains/${aliasHost}`) {
      if (options.domain instanceof Error) throw options.domain;
      return (options.domain ?? { name: aliasHost, projectId, verified: true, apexName: aliasHost }) as never;
    }
    if (path === `/v9/projects/${projectId}`) {
      if (options.project instanceof Error) throw options.project;
      return (options.project ?? { id: projectId }) as never;
    }
    throw new Error(`Unexpected Vercel GET ${path}`);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected network request"); }));
});

describe("team-scoped live Vercel ownership", () => {
  it("checks the page when an exact alias and its project both resolve in the connected team", async () => {
    setResponses();
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${aliasHost}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: 200, state: "shows" });
    expect(vercelGet).toHaveBeenCalledWith("connected-token", `/v4/aliases/${aliasHost}`, { teamId: "team-1" });
    expect(vercelGet).toHaveBeenCalledWith("connected-token", `/v9/projects/${projectId}`, { teamId: "team-1" });
    expect(vercelGet).toHaveBeenCalledWith("connected-token", `/v9/projects/${projectId}/domains/${aliasHost}`, { teamId: "team-1" });
    expect(teamQuery).toHaveBeenCalledWith(expect.objectContaining({ id: "team-1" }));
    expect(deps.get).toHaveBeenCalledOnce();
    expect(identifyToken).not.toHaveBeenCalled();
  });

  it.each([403, 404])("returns not_your_site when the project GET returns %i", async (status) => {
    setResponses({ project: new VercelApiError(status, `/v9/projects/${projectId}`) });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${aliasHost}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: null, state: "not_your_site" });
    expect(vercelGet).toHaveBeenCalledWith("connected-token", `/v9/projects/${projectId}`, { teamId: "team-1" });
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("treats alias GET 403 as not owned, rather than unreachable", async () => {
    setResponses({ alias: new VercelApiError(403, `/v4/aliases/${aliasHost}`) });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${aliasHost}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: null, state: "not_your_site" });
    expect(vercelGet).not.toHaveBeenCalledWith("connected-token", `/v9/projects/${projectId}`, { teamId: "team-1" });
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("rejects a project GET whose id differs from the alias projectId", async () => {
    setResponses({ project: { id: "prj_other" } });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${aliasHost}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: null, state: "not_your_site" });
    expect(vercelGet).toHaveBeenCalledWith("connected-token", `/v9/projects/${projectId}`, { teamId: "team-1" });
    expect(deps.get).not.toHaveBeenCalled();
  });

  it.each([false, undefined])("rejects a custom domain whose verified field is %s", async (verified) => {
    setResponses({ domain: { name: aliasHost, projectId, verified, apexName: aliasHost } });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${aliasHost}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: null, state: "not_your_site" });
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("rejects a domain record for a different host", async () => {
    setResponses({ domain: { name: "other.example", projectId, verified: true, apexName: "other.example" } });
    expect(await linkCheckFor("user-1", { url: `https://${aliasHost}/build`, expectText: "Build 54" }, site())).toMatchObject({ status: null, state: "not_your_site" });
  });

  it.each([403, 404])("treats domain GET %i as not owned", async (status) => {
    setResponses({ domain: new VercelApiError(status, `/v9/projects/${projectId}/domains/${aliasHost}`) });
    expect(await linkCheckFor("user-1", { url: `https://${aliasHost}/build`, expectText: "Build 54" }, site())).toMatchObject({ status: null, state: "not_your_site" });
  });

  it("returns unreachable when the only connection receives a Vercel 500", async () => {
    setResponses({ alias: new VercelApiError(500, `/v4/aliases/${aliasHost}`) });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${aliasHost}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: null, state: "unreachable" });
    expect(deps.get).not.toHaveBeenCalled();
  });

  it.each([403, 404])("checks a vercel.app deployment after alias GET %i", async (status) => {
    setResponses({ alias: new VercelApiError(status, `/v4/aliases/${deploymentHost}`) });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${deploymentHost}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: 200, state: "shows" });
    expect(vercelGet).toHaveBeenCalledWith("connected-token", `/v13/deployments/${deploymentHost}`, { teamId: "team-1" });
    expect(vercelGet).toHaveBeenCalledWith("connected-token", `/v9/projects/${projectId}`, { teamId: "team-1" });
    expect(deps.get).toHaveBeenCalledOnce();
  });

  it("checks an owned vercel.app branch alias without a deployment lookup", async () => {
    setResponses({
      alias: { ...aliasRecord, alias: branchAliasHost },
    });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${branchAliasHost}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: 200, state: "shows" });
    expect(vercelGet).toHaveBeenCalledWith("connected-token", `/v4/aliases/${branchAliasHost}`, { teamId: "team-1" });
    expect(vercelGet).toHaveBeenCalledWith("connected-token", `/v9/projects/${projectId}`, { teamId: "team-1" });
    expect(vercelGet).not.toHaveBeenCalledWith("connected-token", `/v13/deployments/${branchAliasHost}`, { teamId: "team-1" });
    expect(deps.get).toHaveBeenCalledOnce();
  });
});
