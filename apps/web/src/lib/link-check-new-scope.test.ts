import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/connections", () => ({
  getAccessToken: vi.fn(async () => "active-token"),
  listConnectionsWithSync: vi.fn(),
}));
vi.mock("@/lib/vercel-change-gate", () => ({ storedVercelScopes: vi.fn() }));
vi.mock("@/lib/providers/vercel", () => ({
  identifyToken: vi.fn(),
  teamQuery: vi.fn((scope: { id: string }) => ({ teamId: scope.id })),
  vercelGet: vi.fn(),
  VercelApiError: class VercelApiError extends Error {
    constructor(public status: number) { super(); }
  },
}));

import type { AgentViewDeps, Fetched } from "./agent-view";
import { listConnectionsWithSync } from "./connections";
import { linkCheckFor } from "./link-check";
import { identifyToken, vercelGet, VercelApiError } from "./providers/vercel";
import { storedVercelScopes } from "./vercel-change-gate";

const host = "new-scope.example";
const teamA = { kind: "team", id: "team_a", slug: "team-a", name: "Team A" } as const;
const teamB = { kind: "team", id: "team_b", slug: "team-b", name: "Team B" } as const;

function site(): AgentViewDeps & { get: ReturnType<typeof vi.fn> } {
  return {
    resolve: vi.fn(async () => [{ address: "76.76.21.21", family: 4 }]),
    get: vi.fn(async (): Promise<Fetched> => ({
      status: 200,
      type: "text/html",
      body: "<!doctype html><html><body>Build 54</body></html>",
      capped: false,
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("unexpected network request"); }));
  vi.mocked(listConnectionsWithSync).mockResolvedValue([
    { id: "active-connection", provider: "vercel", status: "active" },
  ] as never);
  vi.mocked(storedVercelScopes).mockResolvedValue([{ nodeId: "account-a", scope: teamA, fingerprint: null }]);
  vi.mocked(identifyToken).mockResolvedValue({ scopes: [teamA, teamB] } as never);
});

describe("linkCheckFor with a newly accessible Vercel scope", () => {
  it("checks new live scopes after stored scopes miss without retrying stored scopes", async () => {
    vi.mocked(vercelGet).mockImplementation(async (_token, path, query) => {
      if (path === "/v9/projects/project-b") return { id: "project-b" } as never;
      if (path === `/v9/projects/project-b/domains/${host}`) return { name: host, projectId: "project-b", verified: true, apexName: host } as never;
      if (query?.teamId === teamB.id) return { alias: host, projectId: "project-b", uid: "alias-b", created: "2026-12-01T00:00:00.000Z", createdAt: 1_796_083_200_000, updatedAt: 1_796_083_200_000, deploymentId: "deployment-b" } as never;
      throw new VercelApiError(404, `/v4/aliases/${host}`);
    });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${host}/build`, expectText: "Build 54" }, deps)).toMatchObject({
      status: 200,
      state: "shows",
    });
    expect(deps.get).toHaveBeenCalledOnce();
    expect(identifyToken).toHaveBeenCalledOnce();
    expect(vercelGet).toHaveBeenCalledTimes(4);
    expect(vercelGet).toHaveBeenCalledWith("active-token", `/v4/aliases/${host}`, { teamId: teamA.id });
    expect(vercelGet).toHaveBeenCalledWith("active-token", `/v4/aliases/${host}`, { teamId: teamB.id });
  });

  it("does not identify the token when a stored scope owns the host", async () => {
    vi.mocked(vercelGet).mockImplementation(async (_token, path) => {
      if (path === "/v9/projects/project-a") return { id: "project-a" } as never;
      if (path === `/v9/projects/project-a/domains/${host}`) return { name: host, projectId: "project-a", verified: true, apexName: host } as never;
      return { alias: host, projectId: "project-a", uid: "alias-a", created: "2026-12-01T00:00:00.000Z", deploymentId: "deployment-a" } as never;
    });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${host}/build`, expectText: "Build 54" }, deps)).toMatchObject({
      status: 200,
      state: "shows",
    });
    expect(deps.get).toHaveBeenCalledOnce();
    expect(vercelGet).toHaveBeenCalledTimes(3);
    expect(identifyToken).not.toHaveBeenCalled();
  });

  it.each([403, 404])("returns not_your_site when stored scopes answer %i and identification fails", async (status) => {
    vi.mocked(vercelGet).mockRejectedValue(new VercelApiError(status, `/v4/aliases/${host}`));
    vi.mocked(identifyToken).mockRejectedValue(new Error("identity unavailable"));
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${host}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: null, state: "not_your_site" });
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("returns unreachable when there are no stored scopes and identification fails", async () => {
    vi.mocked(storedVercelScopes).mockResolvedValue([]);
    vi.mocked(identifyToken).mockRejectedValue(new Error("identity unavailable"));
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${host}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: null, state: "unreachable" });
    expect(vercelGet).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("returns unreachable when every scope lookup fails", async () => {
    vi.mocked(vercelGet).mockRejectedValue(new Error("Vercel unavailable"));
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${host}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: null, state: "unreachable" });
    expect(vercelGet).toHaveBeenCalledTimes(2);
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("returns not_your_site when a later scope answers 404 after another lookup fails", async () => {
    vi.mocked(vercelGet).mockImplementation(async (_token, _path, query) => {
      throw query?.teamId === teamA.id
        ? new Error("Vercel unavailable")
        : new VercelApiError(404, `/v4/aliases/${host}`);
    });
    vi.mocked(identifyToken).mockRejectedValue(new Error("identity unavailable"));
    vi.mocked(storedVercelScopes).mockResolvedValue([
      { nodeId: "account-a", scope: teamA, fingerprint: null },
      { nodeId: "account-b", scope: teamB, fingerprint: null },
    ]);
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${host}/build`, expectText: "Build 54" }, deps)).toMatchObject({ status: null, state: "not_your_site" });
    expect(deps.get).not.toHaveBeenCalled();
  });
});
