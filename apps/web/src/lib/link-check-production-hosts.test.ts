import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/vercel-change-gate", () => ({ storedVercelScopes: vi.fn(async () => []) }));

vi.mock("@/lib/incidents", () => ({ incidentsFor: vi.fn() }));
vi.mock("@/lib/projects", () => ({ projectsFor: vi.fn() }));
vi.mock("@/lib/connections", () => ({ listConnectionsWithSync: vi.fn(), getAccessToken: vi.fn(async () => "active-token") }));
vi.mock("@/lib/providers/vercel", () => ({
  identifyToken: vi.fn(async () => ({ scopes: [{ kind: "user", id: "owner-1" }] })),
  listProjects: vi.fn(async () => ({ projects: [{ id: "project-1", accountId: "owner-1" }], truncated: false })),
  listProjectDomains: vi.fn(async () => [{ name: "primary.example", verified: true }, { name: "secondary.example", verified: true }]),
  teamQuery: vi.fn(() => ({})),
  vercelGet: vi.fn(async () => ({ id: "deployment-1", url: "site-git-main-owner.vercel.app", projectId: "project-1" })),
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
      productionUrl: "https://primary.example",
      vercelProductionUrls: ["https://primary.example", "https://secondary.example"],
      vercelUrls: ["https://primary.example", "https://secondary.example"],
      aliasHosts: [],
      deployments: [],
    }],
  } as never);
});

describe("linkCheckFor with more than one connected Vercel project", () => {
  it("accepts a subdomain of every Vercel production host linked to the repo", async () => {
    const url = "https://preview.secondary.example/build";
    const deps = site();

    expect(await linkCheckFor("user-1", { url, expectText: "Build 54" }, deps)).toMatchObject({
      url,
      status: null,
      state: "not_your_site",
      summary: expect.any(String),
    });
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });
});
