import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/vercel-change-gate", () => ({ storedVercelScopes: vi.fn(async () => []) }));

vi.mock("@/lib/connections", () => ({
  getAccessToken: vi.fn(),
  listConnectionsWithSync: vi.fn(),
}));
vi.mock("@/lib/providers/vercel", () => ({
  identifyToken: vi.fn(),
  listProjects: vi.fn(),
  listProjectDomains: vi.fn(),
  teamQuery: vi.fn(() => ({})),
  vercelGet: vi.fn(),
  VercelApiError: class VercelApiError extends Error {
    constructor(public status: number) { super(); }
  },
}));

import type { AgentViewDeps, Fetched } from "./agent-view";
import { getAccessToken, listConnectionsWithSync } from "./connections";
import { linkCheckFor } from "./link-check";
import { identifyToken, listProjectDomains, listProjects, teamQuery, vercelGet } from "./providers/vercel";

const scope = { kind: "user", id: "owner-1", slug: "owner", name: "Owner" } as const;

function site(): AgentViewDeps & { resolve: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> } {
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

const project = (id: string) => ({ id, name: id, accountId: "owner-1" });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("unexpected network request"); }));
  vi.mocked(getAccessToken).mockImplementation(async (connectionId) => `${connectionId}-token`);
  vi.mocked(identifyToken).mockResolvedValue({ scopes: [scope] } as never);
  vi.mocked(listProjects).mockResolvedValue({ projects: [], truncated: false } as never);
  vi.mocked(listProjectDomains).mockResolvedValue([]);
});

describe("linkCheckFor Vercel lookup error isolation", () => {
  it("checks a later active connection after an unrelated connection fails", async () => {
    vi.mocked(listConnectionsWithSync).mockResolvedValue([
      { id: "broken-connection", provider: "vercel", status: "active" },
      { id: "owning-connection", provider: "vercel", status: "active" },
    ] as never);
    vi.mocked(identifyToken).mockResolvedValue({ scopes: [scope] } as never);
    vi.mocked(vercelGet).mockImplementation(async (token, path) => {
      if (token === "broken-connection-token") throw new Error("Vercel unavailable");
      if (path === "/v9/projects/owned-project") return { id: "owned-project" } as never;
      if (path === "/v9/projects/owned-project/domains/owned.example") return { name: "owned.example", projectId: "owned-project", verified: true, apexName: "owned.example" } as never;
      return { alias: "owned.example", projectId: "owned-project", uid: "alias-1", created: "2026-12-01T00:00:00.000Z", deploymentId: "deployment-1" } as never;
    });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: "https://owned.example/build", expectText: "Build 54" }, deps)).toMatchObject({
      status: 200,
      state: "shows",
    });
    expect(getAccessToken).toHaveBeenCalledWith("owning-connection");
    expect(deps.get).toHaveBeenCalledOnce();
  });

  it("checks a later scope after an unrelated scope lookup fails", async () => {
    vi.mocked(listConnectionsWithSync).mockResolvedValue([
      { id: "active-connection", provider: "vercel", status: "active" },
    ] as never);
    const brokenScope = { kind: "team", id: "team-broken", slug: "broken", name: "Broken" } as const;
    const ownedScope = { kind: "team", id: "team-owned", slug: "owned", name: "Owned" } as const;
    vi.mocked(identifyToken).mockResolvedValue({ scopes: [brokenScope, ownedScope] } as never);
    vi.mocked(teamQuery).mockImplementation((scope) => ({ teamId: scope.id }));
    vi.mocked(vercelGet).mockImplementation(async (_token, path, query) => {
      if (query?.teamId === "team-broken") throw new Error("Vercel unavailable");
      if (path === "/v9/projects/owned-project") return { id: "owned-project" } as never;
      if (path === "/v9/projects/owned-project/domains/owned.example") return { name: "owned.example", projectId: "owned-project", verified: true, apexName: "owned.example" } as never;
      return { alias: "owned.example", projectId: "owned-project", uid: "alias-1", created: "2026-12-01T00:00:00.000Z", deploymentId: "deployment-1" } as never;
    });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: "https://owned.example/build", expectText: "Build 54" }, deps)).toMatchObject({
      status: 200,
      state: "shows",
    });
    expect(vercelGet).toHaveBeenCalledWith("active-connection-token", "/v4/aliases/owned.example", { teamId: "team-owned" });
    expect(deps.get).toHaveBeenCalledOnce();
  });
});
