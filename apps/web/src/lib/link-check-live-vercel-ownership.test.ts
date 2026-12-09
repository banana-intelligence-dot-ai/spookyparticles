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

type Project = { id: string; name: string; accountId: string; domains: { name: string; verified: boolean }[] };
type Account = { userId: string; projects: Project[]; errorPath?: string };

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
    if (url.pathname === account.errorPath) return json({ error: { message: "Vercel unavailable" } }, 503);
    if (url.pathname === "/v2/user") return json({ user: { id: account.userId, username: account.userId } });
    if (url.pathname === "/v2/teams") return json({ teams: [], pagination: {} });
    if (url.pathname === "/v10/projects") return json({ projects: account.projects.map((project) => ({ id: project.id })), pagination: {} });
    const projectPath = url.pathname.match(/^\/v9\/projects\/([^/]+)$/);
    if (projectPath) {
      const project = account.projects.find((candidate) => candidate.id === decodeURIComponent(projectPath[1]));
      return project ? json({ id: project.id }) : json({ error: { message: "not found" } }, 404);
    }
    const domainPath = url.pathname.match(/^\/v9\/projects\/([^/]+)\/domains\/([^/]+)$/);
    if (domainPath) {
      const project = account.projects.find((candidate) => candidate.id === decodeURIComponent(domainPath[1]));
      const domain = project?.domains.find((candidate) => candidate.name.toLowerCase().replace(/\.$/, "") === decodeURIComponent(domainPath[2]));
      return project && domain ? json({ name: domain.name.toLowerCase().replace(/\.$/, ""), projectId: project.id, verified: domain.verified, apexName: domain.name.toLowerCase().replace(/\.$/, "") }) : json({ error: { message: "not found" } }, 404);
    }
    const alias = url.pathname.match(/^\/v4\/aliases\/([^/]+)$/);
    if (alias) {
      const host = decodeURIComponent(alias[1]);
      const project = account.projects.find((candidate) => candidate.domains.some((domain) => domain.name.toLowerCase().replace(/\.$/, "") === host));
      const domain = project?.domains.find((candidate) => candidate.name.toLowerCase().replace(/\.$/, "") === host);
      return project && domain ? json({ alias: domain.name, projectId: project.id, uid: "alias-1", created: "2026-12-01T00:00:00.000Z", deploymentId: "deployment-1" }) : json({ error: { message: "not found" } }, 404);
    }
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

function stored(host: string) {
  return {
    projects: [{
      name: "owner/stored-site",
      kind: "host",
      host: "Vercel",
      vercelConnectionId: "active-connection",
      productionUrl: `https://${host}`,
      vercelUrls: [`https://${host}`],
      aliasHosts: [host],
      deployments: [],
    }],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  accounts.clear();
  installVercelApi();
  vi.mocked(listConnectionsWithSync).mockResolvedValue([{
    id: "active-connection",
    provider: "vercel",
    status: "active",
  }] as never);
  vi.mocked(getAccessToken).mockImplementation(async (connectionId) => `${connectionId}-token`);
  vi.mocked(projectsFor).mockResolvedValue({ projects: [] } as never);
});

describe("linkCheckFor live Vercel domain ownership", () => {
  it("fetches an exact verified host Vercel lists live for an active connection", async () => {
    accounts.set("active-connection-token", {
      userId: "owner-1",
      projects: [{
        id: "project-1",
        name: "live-site",
        accountId: "owner-1",
        domains: [{ name: "LIVE.EXAMPLE.", verified: true }],
      }],
    });
    const inputUrl = "https://LIVE.EXAMPLE./build";
    const deps = site();

    expect(await linkCheckFor("user-1", { url: inputUrl, expectText: "Build 54" }, deps)).toMatchObject({
      url: inputUrl,
      status: 200,
      state: "shows",
      summary: expect.any(String),
    });
    expect(deps.get).toHaveBeenCalledOnce();
    expect(deps.get.mock.calls[0][0].toString()).toBe("https://live.example/build");
  });

  it("does not trust a host present only in stored graph data", async () => {
    accounts.set("active-connection-token", {
      userId: "owner-1",
      projects: [{ id: "project-1", name: "live-site", accountId: "owner-1", domains: [] }],
    });
    vi.mocked(projectsFor).mockResolvedValue(stored("stale.example") as never);
    const url = "https://stale.example/build";
    const deps = site();

    expect(await linkCheckFor("user-1", { url, expectText: "Build 54" }, deps)).toMatchObject({
      url,
      status: null,
      state: "not_your_site",
      summary: expect.any(String),
    });
    expect(getAccessToken).toHaveBeenCalledWith("active-connection");
    expect(vercelFetch).toHaveBeenCalled();
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("does not count a domain Vercel returns as unverified", async () => {
    accounts.set("active-connection-token", {
      userId: "owner-1",
      projects: [{
        id: "project-1",
        name: "live-site",
        accountId: "owner-1",
        domains: [{ name: "unverified.example", verified: false }],
      }],
    });
    vi.mocked(projectsFor).mockResolvedValue(stored("unverified.example") as never);
    const url = "https://unverified.example/build";
    const deps = site();

    expect(await linkCheckFor("user-1", { url, expectText: "Build 54" }, deps)).toMatchObject({
      url,
      status: null,
      state: "not_your_site",
      summary: expect.any(String),
    });
    expect(getAccessToken).toHaveBeenCalledWith("active-connection");
    expect(vercelFetch).toHaveBeenCalled();
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("returns unreachable and does not fetch the page when Vercel fails", async () => {
    accounts.set("active-connection-token", {
      userId: "owner-1",
      projects: [],
      errorPath: "/v4/aliases/stored.example",
    });
    vi.mocked(projectsFor).mockResolvedValue(stored("stored.example") as never);
    const url = "https://stored.example/build";
    const deps = site();

    expect(await linkCheckFor("user-1", { url, expectText: "Build 54" }, deps)).toMatchObject({
      url,
      status: null,
      state: "unreachable",
      summary: expect.stringMatching(/Vercel|reach|try|tempor/i),
    });
    expect(getAccessToken).toHaveBeenCalledWith("active-connection");
    expect(vercelFetch).toHaveBeenCalled();
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });
});
