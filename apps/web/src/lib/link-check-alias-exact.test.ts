import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/vercel-change-gate", () => ({ storedVercelScopes: vi.fn(async () => []) }));

vi.mock("@/lib/incidents", () => ({ incidentsFor: vi.fn() }));
vi.mock("@/lib/projects", () => ({ projectsFor: vi.fn() }));
vi.mock("@/lib/connections", () => ({ listConnectionsWithSync: vi.fn(), getAccessToken: vi.fn(async () => "active-token") }));
vi.mock("@/lib/providers/vercel", () => ({
  identifyToken: vi.fn(async () => ({ scopes: [{ kind: "user", id: "owner-1" }] })),
  listProjects: vi.fn(async () => ({ projects: [{ id: "project-1", accountId: "owner-1" }], truncated: false })),
  listProjectDomains: vi.fn(async () => [{ name: "alias.example", verified: true }]),
  teamQuery: vi.fn(() => ({})),
  vercelGet: vi.fn(async (_token: string, path: string) => {
    const host = decodeURIComponent(path.split("/").pop() ?? "");
    if (path === "/v9/projects/project-1") return { id: "project-1" };
    if (path === "/v9/projects/project-1/domains/" + host) return { name: host, projectId: "project-1", verified: true, apexName: host };
    return host === "alias.example" ? { alias: host, projectId: "project-1", uid: "alias-1", created: "2026-12-01T00:00:00.000Z", deploymentId: "deployment-1" } : {};
  }),
  VercelApiError: class VercelApiError extends Error { constructor(public status: number) { super(); } },
}));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));

import { getDb } from "@/db";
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

function activeVercelConnection() {
  const rows = [{ id: "connection-1" }];
  const result = Object.assign(Promise.resolve(rows), { limit: vi.fn(async () => rows) });
  return { select: vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn(() => result) })) })) };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(activeVercelConnection() as never);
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
      productionUrl: "https://production.example",
      vercelUrls: ["https://production.example"],
      aliasHosts: ["Alias.Example."],
      deployments: [],
    }],
  } as never);
});

describe("linkCheckFor Vercel aliases", () => {
  it("allows production subdomains and a normalized exact alias, but not alias subdomains", async () => {
    const deps = site();
    const productionUrl = "https://preview.production.example/build";
    const exactAliasUrl = "https://alias.example./build";
    const aliasSubdomainUrl = "https://preview.alias.example/build";

    expect(await linkCheckFor("user-1", { url: productionUrl, expectText: "Build 54" }, deps)).toMatchObject({
      url: productionUrl,
      status: null,
      state: "not_your_site",
    });
    expect(await linkCheckFor("user-1", { url: exactAliasUrl, expectText: "Build 54" }, deps)).toMatchObject({
      url: exactAliasUrl,
      status: 200,
      state: "shows",
    });
    expect(await linkCheckFor("user-1", { url: aliasSubdomainUrl, expectText: "Build 54" }, deps)).toMatchObject({
      url: aliasSubdomainUrl,
      status: null,
      state: "not_your_site",
      summary: expect.any(String),
    });
    expect(deps.get).toHaveBeenCalledOnce();
  });
});
