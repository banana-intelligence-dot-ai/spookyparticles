import { beforeEach, describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  after: vi.fn(),
  connection: vi.fn(async () => undefined),
  recordAgentUse: vi.fn(),
}));

vi.mock("next/server", () => ({ after: routeMocks.after, connection: routeMocks.connection }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: routeMocks.recordAgentUse }));
vi.mock("@/lib/vercel-change-gate", () => ({ storedVercelScopes: vi.fn(async () => []) }));

vi.mock("@/lib/incidents", () => ({ incidentsFor: vi.fn() }));
vi.mock("@/lib/projects", () => ({ projectsFor: vi.fn() }));
vi.mock("@/lib/connections", () => ({ listConnectionsWithSync: vi.fn(), getAccessToken: vi.fn(async () => "active-token") }));
vi.mock("@/lib/providers/vercel", () => {
  class VercelApiError extends Error { constructor(public status: number) { super(); } }
  return {
    identifyToken: vi.fn(async () => ({ scopes: [{ kind: "user", id: "owner-1" }] })),
    listProjects: vi.fn(async () => ({ projects: [{ id: "project-1", accountId: "owner-1" }], truncated: false })),
    listProjectDomains: vi.fn(async () => [{ name: "example.com", verified: true }]),
    teamQuery: vi.fn(() => ({})),
    vercelGet: vi.fn(async (_token: string, path: string) => {
      const host = decodeURIComponent(path.split("/").pop() ?? "");
      if (path === "/v9/projects/project-1") return { id: "project-1" };
      if (path === "/v9/projects/project-1/domains/" + host) return { name: host, projectId: "project-1", verified: true, apexName: host };
      if (path.startsWith("/v4/aliases/") && host === "example.com") return { alias: host, projectId: "project-1", uid: "alias-1", created: "2026-12-01T00:00:00.000Z", deploymentId: "deployment-1" };
      if (path.startsWith("/v13/deployments/") && host === "site-git-main-owner.vercel.app") return { id: "deployment-1", url: host, projectId: "project-1" };
      throw new VercelApiError(404);
    }),
    VercelApiError,
  };
});
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));

import type { AgentViewDeps, Fetched } from "./agent-view";
import { linkCheckFor, linkCheckInput } from "./link-check";
import { projectsFor } from "./projects";
import { listConnectionsWithSync } from "./connections";
import { setupMarkdown } from "./setup-markdown";
import { GET as agentsMarkdown } from "@/app/agents.md/route";
import { toolsFor } from "@/lib/mcp/tools";
import type { Actor } from "@/lib/actor";

const owned = {
  projects: [{
    name: "owner/site",
    kind: "repo",
    host: null,
    vercelConnectionId: "connection-1",
    vercelConnected: true,
    vercelUrls: ["https://example.com", "https://site-git-main-owner.vercel.app"],
    productionUrl: "https://example.com",
    deployments: [{
      environment: "Preview",
      url: "https://site-git-main-owner.vercel.app",
      provider: "Vercel",
    }],
  }],
};

function site(pages: Record<string, Fetched>): AgentViewDeps & { resolve: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> } {
  return {
    resolve: vi.fn(async () => [{ address: "76.76.21.21", family: 4 }]),
    get: vi.fn(async (url: URL) => pages[url.toString()] ?? { status: 404, body: "", capped: false }),
  };
}

const html = (body: string): Fetched => ({
  status: 200,
  type: "text/html",
  body: `<!doctype html><html><head><title>Not visible</title></head><body>${body}</body></html>`,
  capped: false,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listConnectionsWithSync).mockResolvedValue([{ id: "connection-1", provider: "vercel", status: "active" }] as never);
  vi.mocked(projectsFor).mockResolvedValue(owned as never);
});

describe("linkCheckInput", () => {
  it("accepts an https URL on port 443 and trims the expected text", () => {
    expect(linkCheckInput({ url: "https://example.com:443/preview", expectText: " Build 54 " })).toMatchObject({ expectText: "Build 54" });
  });

  it.each([
    { url: "http://example.com/", expectText: "Build 54" },
    { url: "https://example.com:8443/", expectText: "Build 54" },
    { url: "https://user:pass@example.com/", expectText: "Build 54" },
    { url: `https://example.com/${"x".repeat(500)}`, expectText: "Build 54" },
    { url: "https://example.com/" },
    { url: "https://example.com/", expectText: "" },
    { url: "https://example.com/", expectText: "x".repeat(201) },
  ])("refuses unsafe or incomplete input %j", (raw) => {
    expect(() => linkCheckInput(raw)).toThrow();
  });
});

describe("linkCheckFor", () => {
  it.each([
    ["the production host", "https://example.com/preview", "shows", "<p>Build <strong>54</strong></p>"],
    ["a stored Vercel deployment host", "https://site-git-main-owner.vercel.app/preview", "shows", "<p>Build <strong>54</strong></p>"],
  ])("fetches %s and reports %s", async (_label, url, state, body) => {
    const deps = site({ [url]: html(body) });
    const result = await linkCheckFor("user-1", { url, expectText: "Build 54" }, deps);

    expect(result).toMatchObject({ url, status: 200, state, summary: expect.any(String) });
    expect(deps.get).toHaveBeenCalledOnce();
    expect(deps.get.mock.calls[0][0].toString()).toBe(url);
  });

  it("refuses a subdomain of the production host without fetching", async () => {
    const url = "https://docs.example.com/preview";
    const deps = site({ [url]: html("<p>Build 53</p>") });
    expect(await linkCheckFor("user-1", { url, expectText: "Build 54" }, deps)).toMatchObject({
      url,
      status: null,
      state: "not_your_site",
      summary: expect.any(String),
    });
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("returns not_your_site without resolving or requesting a host the user does not own", async () => {
    const deps = site({});
    const url = "https://example.com.evil.test/preview";

    expect(await linkCheckFor("user-1", { url, expectText: "Build 54" }, deps)).toMatchObject({
      url,
      status: null,
      state: "not_your_site",
      summary: expect.any(String),
    });
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });

  it("returns not_your_site over MCP for a host outside the caller's connections", async () => {
    vi.mocked(listConnectionsWithSync).mockResolvedValue([]);
    const deps = site({});
    const actor = { userId: "user-1", via: "api_key", scopes: ["read"], label: "test" } as Actor;

    const result = await toolsFor(actor).link_check.run({
      url: "https://nextjs.org/preview",
      expectText: "Build 54",
    });

    expect(result).toMatchObject({
      url: "https://nextjs.org/preview",
      status: null,
      state: "not_your_site",
    });
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });

  it.each([401, 403])("reports %i as site_protected", async (status) => {
    const url = "https://example.com/preview";
    const result = await linkCheckFor("user-1", { url, expectText: "Build 54" }, site({
      [url]: { status, body: "", capped: false },
    }));

    expect(result).toMatchObject({ url, status, state: "site_protected" });
  });

  it("reports a non-200 response as bad_status", async () => {
    const url = "https://example.com/missing";

    expect(await linkCheckFor("user-1", { url, expectText: "Build 54" }, site({}))).toMatchObject({
      url,
      status: 404,
      state: "bad_status",
    });
  });

  it("does not follow a redirect to a different owned host", async () => {
    const url = "https://docs.example.com/preview";
    const deps = site({
      [url]: { status: 302, location: "https://example.com/preview", body: "", capped: false },
      "https://example.com/preview": html("Build 54"),
    });

    expect(await linkCheckFor("user-1", { url, expectText: "Build 54" }, deps)).toMatchObject({
      url,
      status: null,
      state: "not_your_site",
    });
    expect(deps.get).not.toHaveBeenCalled();
  });
});

describe("agent instructions", () => {
  it("lists the link check in agents.md", async () => {
    const body = await (await agentsMarkdown(new Request("https://spookyparticles.com/agents.md"))).text();
    expect(body).toContain("/api/v1/link-check");
    expect(body).toContain("`link_check`");
  });

  it("advertises the check after its live gate passes", () => {
    const body = setupMarkdown();

    expect(body).toMatch(/link-check/);
    // The MCP server no longer lists link_check, so setup.md points to the REST route only.
    expect(body).not.toMatch(/`link_check`/);
  });
});
