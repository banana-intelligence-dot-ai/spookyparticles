import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/vercel-change-gate", () => ({ storedVercelScopes: vi.fn(async () => []) }));

vi.mock("@/lib/incidents", () => ({ incidentsFor: vi.fn() }));
vi.mock("@/lib/projects", () => ({ projectsFor: vi.fn() }));
vi.mock("@/lib/connections", () => ({
  getAccessToken: vi.fn(),
  listConnectionsWithSync: vi.fn(),
}));
vi.mock("@/db", () => ({ getDb: vi.fn(), schema: {} }));

import type { AgentViewDeps, Fetched } from "./agent-view";
import { getAccessToken, listConnectionsWithSync } from "./connections";
import { linkCheckFor } from "./link-check";
import { projectsFor } from "./projects";

type Account = {
  userId: string;
  projects: { id: string; name: string; accountId: string }[];
  deploymentHost?: string;
  deployment?: { id: string; aliasAssigned: boolean; duration: number; readyState: string };
};

const accounts = new Map<string, Account>();
const vercelFetch = vi.fn<typeof fetch>();

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function installVercelApi() {
  vercelFetch.mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
    const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
    const account = accounts.get(token);
    if (!account) return json({ error: { message: "unknown token" } }, 401);
    if (url.pathname === "/v2/user") return json({ user: { id: account.userId, username: account.userId } });
    if (url.pathname === "/v2/teams") return json({ teams: [], pagination: {} });
    if (url.pathname === "/v10/projects") return json({
      projects: account.projects.map((project) => ({ ...project, live: true, targets: {}, latestDeployments: [] })),
      pagination: {},
    });
    const projectPath = url.pathname.match(/^\/v9\/projects\/([^/]+)$/);
    if (projectPath) {
      const project = account.projects.find((candidate) => candidate.id === decodeURIComponent(projectPath[1]));
      return project ? json({ id: project.id }) : json({ error: { message: "not found" } }, 404);
    }
    const domains = url.pathname.match(/^\/v9\/projects\/([^/]+)\/domains$/);
    if (domains) return json({ domains: [], pagination: {} });
    const deployment = url.pathname.match(/^\/v13\/deployments\/([^/]+)$/);
    if (deployment && account.deployment && account.deploymentHost === decodeURIComponent(deployment[1])) return json(account.deployment);
    if (deployment) return json({ error: { message: "not found" } }, 404);
    return json({ error: { message: `unmocked Vercel GET ${url.pathname}` } }, 404);
  });
  vi.stubGlobal("fetch", vercelFetch);
}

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

function storedDeployment(host: string) {
  return {
    projects: [{
      name: "owner/site",
      kind: "repo",
      host: null,
      vercelConnectionId: "active-connection",
      vercelConnected: true,
      productionUrl: null,
      vercelUrls: [`https://${host}`],
      aliasHosts: [host],
      deployments: [{ environment: "Preview", url: `https://${host}`, provider: "Vercel" }],
    }],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  accounts.clear();
  installVercelApi();
  vi.mocked(getAccessToken).mockImplementation(async (connectionId) => `${connectionId}-token`);
  vi.mocked(projectsFor).mockResolvedValue({ projects: [] } as never);
});

describe("linkCheckFor live Vercel deployment ownership", () => {
  it("does not trust a deployment host whose live record belongs to another team or project", async () => {
    vi.mocked(listConnectionsWithSync).mockResolvedValue([{
      id: "active-connection",
      provider: "vercel",
      status: "active",
    }] as never);
    accounts.set("active-connection-token", {
      userId: "owner-1",
      projects: [{ id: "project-owned", name: "owned", accountId: "owner-1" }],
      deploymentHost: "other-team-preview.vercel.app",
      deployment: {
        id: "deployment-other",
        aliasAssigned: true,
        duration: 12_345,
        readyState: "READY",
      },
    });
    vi.mocked(projectsFor).mockResolvedValue(storedDeployment("other-team-preview.vercel.app") as never);
    const url = "https://other-team-preview.vercel.app/build";
    const deps = site();

    expect(await linkCheckFor("user-1", { url, expectText: "Build 54" }, deps)).toMatchObject({
      url,
      status: null,
      state: "not_your_site",
      summary: expect.any(String),
    });
    expect(vercelFetch.mock.calls.some(([input]) => {
      const called = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
      return called.pathname === "/v13/deployments/other-team-preview.vercel.app";
    })).toBe(true);
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("never gets or uses a revoked connection token", async () => {
    vi.mocked(listConnectionsWithSync).mockResolvedValue([
      { id: "active-connection", provider: "vercel", status: "active" },
      { id: "revoked-connection", provider: "vercel", status: "revoked" },
    ] as never);
    accounts.set("active-connection-token", { userId: "owner-1", projects: [] });
    accounts.set("revoked-connection-token", {
      userId: "revoked-owner",
      projects: [{ id: "revoked-project", name: "revoked", accountId: "revoked-owner" }],
    });
    const url = "https://revoked.example/build";
    const deps = site();

    expect(await linkCheckFor("user-1", { url, expectText: "Build 54" }, deps)).toMatchObject({
      url,
      status: null,
      state: "not_your_site",
    });
    expect(getAccessToken).toHaveBeenCalledWith("active-connection");
    expect(getAccessToken).not.toHaveBeenCalledWith("revoked-connection");
    expect(vercelFetch.mock.calls.some(([, init]) => new Headers(init?.headers).get("authorization") === "Bearer revoked-connection-token")).toBe(false);
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("uses GET for every Vercel ownership call", async () => {
    vi.mocked(listConnectionsWithSync).mockResolvedValue([{
      id: "active-connection",
      provider: "vercel",
      status: "active",
    }] as never);
    accounts.set("active-connection-token", {
      userId: "owner-1",
      projects: [{ id: "project-1", name: "site", accountId: "owner-1" }],
    });
    const url = "https://not-owned.example/build";
    const deps = site();

    expect(await linkCheckFor("user-1", { url, expectText: "Build 54" }, deps)).toMatchObject({
      url,
      status: null,
      state: "not_your_site",
    });
    expect(vercelFetch).toHaveBeenCalled();
    expect(vercelFetch.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
    expect(deps.get).not.toHaveBeenCalled();
  });
});
