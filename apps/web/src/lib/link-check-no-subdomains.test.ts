import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/vercel-change-gate", () => ({ storedVercelScopes: vi.fn(async () => []) }));

vi.mock("@/lib/incidents", () => ({ incidentsFor: vi.fn() }));
vi.mock("@/lib/projects", () => ({ projectsFor: vi.fn() }));
vi.mock("@/lib/connections", () => ({ listConnectionsWithSync: vi.fn(), getAccessToken: vi.fn(async () => "active-token") }));
vi.mock("@/lib/providers/vercel", () => ({
  identifyToken: vi.fn(async () => ({ scopes: [{ kind: "user", id: "owner-1" }] })),
  listProjects: vi.fn(async () => ({ projects: [{ id: "project-1", accountId: "owner-1" }], truncated: false })),
  listProjectDomains: vi.fn(async () => [{ name: "custom.example", verified: true }, { name: "production.example", verified: true }, { name: "alias.example", verified: true }, { name: "deployment.example", verified: true }]),
  teamQuery: vi.fn(() => ({})),
  vercelGet: vi.fn(async () => ({ id: "deployment-1", url: "site-git-main-owner.vercel.app", projectId: "project-1" })),
  VercelApiError: class VercelApiError extends Error { constructor(public status: number) { super(); } },
}));
vi.mock("@/db", () => ({ getDb: vi.fn(), schema: {} }));

import type { AgentViewDeps, Fetched } from "./agent-view";
import { listConnectionsWithSync } from "./connections";
import { linkCheckFor } from "./link-check";
import { projectsFor } from "./projects";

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
  vi.mocked(listConnectionsWithSync).mockResolvedValue([{
    id: "connection-1",
    provider: "vercel",
    status: "active",
  }] as never);
  vi.mocked(projectsFor).mockResolvedValue({
    projects: [{
      name: "owner/site",
      kind: "repo",
      host: null,
      vercelConnectionId: "connection-1",
      vercelConnected: true,
      productionUrl: "https://CUSTOM.EXAMPLE./",
      vercelProductionUrls: ["https://PRODUCTION.EXAMPLE./"],
      aliasHosts: ["ALIAS.EXAMPLE."],
      vercelUrls: ["https://DEPLOYMENT.EXAMPLE./"],
      deployments: [],
    }],
  } as never);
});

describe("linkCheckFor exact Vercel hosts", () => {
  it("removes subdomain matching on purpose for safety from production, custom, alias, and deployment hosts", async () => {
    const urls = [
      "https://preview.production.example/build",
      "https://preview.custom.example/build",
      "https://preview.alias.example/build",
      "https://preview.deployment.example/build",
    ];
    const deps = site();
    const results = await Promise.all(urls.map((url) => linkCheckFor("user-1", { url, expectText: "Build 54" }, deps)));

    expect(results).toEqual(urls.map((url) => expect.objectContaining({
      url,
      status: null,
      state: "not_your_site",
      summary: expect.any(String),
    })));
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });
});
