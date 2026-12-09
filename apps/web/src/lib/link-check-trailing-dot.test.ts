import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/vercel-change-gate", () => ({ storedVercelScopes: vi.fn(async () => []) }));

vi.mock("@/lib/incidents", () => ({ incidentsFor: vi.fn() }));
vi.mock("@/lib/projects", () => ({ projectsFor: vi.fn() }));
vi.mock("@/lib/connections", () => ({ listConnectionsWithSync: vi.fn(), getAccessToken: vi.fn(async () => "active-token") }));
vi.mock("@/lib/providers/vercel", () => ({
  identifyToken: vi.fn(async () => ({ scopes: [{ kind: "user", id: "owner-1" }] })),
  listProjects: vi.fn(async () => ({ projects: [{ id: "project-1", accountId: "owner-1" }], truncated: false })),
  listProjectDomains: vi.fn(async () => [{ name: "own.example", verified: true }]),
  teamQuery: vi.fn(() => ({})),
  vercelGet: vi.fn(async (_token: string, path: string) => {
    const host = decodeURIComponent(path.split("/").pop() ?? "");
    if (path === "/v9/projects/project-1") return { id: "project-1" };
    if (path === "/v9/projects/project-1/domains/" + host) return { name: host, projectId: "project-1", verified: true, apexName: host };
    return host === "own.example" ? { alias: host, projectId: "project-1", uid: "alias-1", created: "2026-12-01T00:00:00.000Z", deploymentId: "deployment-1" } : {};
  }),
  VercelApiError: class VercelApiError extends Error { constructor(public status: number) { super(); } },
}));
vi.mock("@/db", () => ({ getDb: vi.fn(), schema: {} }));

import type { AgentViewDeps, Fetched } from "./agent-view";
import { linkCheckFor } from "./link-check";
import { projectsFor } from "./projects";
import { listConnectionsWithSync } from "./connections";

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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listConnectionsWithSync).mockResolvedValue([{ id: "connection-1", provider: "vercel", status: "active" }] as never);
  vi.mocked(projectsFor).mockResolvedValue({
    projects: [{
      name: "owner/site",
      kind: "repo",
      host: null,
      vercelConnectionId: "connection-1",
      vercelConnected: true,
      productionUrl: "https://own.example",
      vercelUrls: ["https://own.example"],
      aliasHosts: [],
      deployments: [],
    }],
  } as never);
});

describe("linkCheckFor trailing-dot hostnames", () => {
  it("removes the trailing dot before resolving and fetching the owned URL", async () => {
    const inputUrl = "https://own.example./x";
    const fetchedUrl = "https://own.example/x";
    const deps = site();

    expect(await linkCheckFor("user-1", { url: inputUrl, expectText: "Build 54" }, deps)).toMatchObject({
      url: inputUrl,
      status: 200,
      state: "shows",
      summary: expect.any(String),
    });
    expect(deps.resolve).toHaveBeenCalledWith("own.example");
    expect(deps.get).toHaveBeenCalledOnce();
    expect(deps.get.mock.calls[0][0].toString()).toBe(fetchedUrl);
  });
});
