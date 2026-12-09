import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/connections", () => ({
  getAccessToken: vi.fn(),
  listConnectionsWithSync: vi.fn(),
}));
vi.mock("@/lib/vercel-change-gate", () => ({ storedVercelScopes: vi.fn() }));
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
import { identifyToken, listProjectDomains, listProjects, vercelGet, VercelApiError } from "./providers/vercel";
import { storedVercelScopes } from "./vercel-change-gate";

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

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("unexpected network request"); }));
  vi.mocked(getAccessToken).mockImplementation(async (connectionId) => `${connectionId}-token`);
  vi.mocked(identifyToken).mockResolvedValue({ scopes: [scope] } as never);
  vi.mocked(storedVercelScopes).mockResolvedValue([]);
  vi.mocked(listProjects).mockResolvedValue({ projects: [], truncated: false } as never);
  vi.mocked(listProjectDomains).mockResolvedValue([]);
  vi.mocked(vercelGet).mockImplementation(async (_token, path) => { throw new VercelApiError(404, path); });
});

describe("linkCheckFor bounded Vercel ownership lookups", () => {
  it("uses stored scopes before identifying the token for a connection with 50 projects", async () => {
    vi.mocked(listConnectionsWithSync).mockResolvedValue([
      { id: "large-connection", provider: "vercel", status: "active" },
    ] as never);
    vi.mocked(storedVercelScopes).mockResolvedValue([{ nodeId: "account-1", scope, fingerprint: null }]);
    vi.mocked(listProjects).mockResolvedValue({
      projects: Array.from({ length: 50 }, (_, index) => ({
        id: `project-${index}`,
        name: `project-${index}`,
        accountId: "owner-1",
      })),
      truncated: false,
    } as never);

    expect(await linkCheckFor("user-1", { url: "https://not-owned.example/build", expectText: "Build 54" }, site())).toMatchObject({
      status: null,
      state: "not_your_site",
    });
    expect(storedVercelScopes).toHaveBeenCalledOnce();
    expect(identifyToken).toHaveBeenCalledOnce();
    expect(vercelGet).toHaveBeenCalledTimes(1);
    expect(listProjects).not.toHaveBeenCalled();
    expect(listProjectDomains).not.toHaveBeenCalled();
  });

  it("uses at most two live GETs per stored scope for a vercel.app host", async () => {
    vi.mocked(listConnectionsWithSync).mockResolvedValue([
      { id: "large-connection", provider: "vercel", status: "active" },
    ] as never);
    const secondScope = { kind: "team", id: "team-2", slug: "team-2", name: "Team 2" } as const;
    vi.mocked(storedVercelScopes).mockResolvedValue([
      { nodeId: "account-1", scope, fingerprint: null },
      { nodeId: "account-2", scope: secondScope, fingerprint: null },
    ]);
    expect(await linkCheckFor("user-1", { url: "https://missing.vercel.app/build", expectText: "Build 54" }, site())).toMatchObject({
      status: null,
      state: "not_your_site",
    });
    expect(identifyToken).toHaveBeenCalledOnce();
    expect(vercelGet).toHaveBeenCalledTimes(4);
  });

  it("runs ownership lookups for active connections in parallel", async () => {
    vi.mocked(listConnectionsWithSync).mockResolvedValue([
      { id: "connection-1", provider: "vercel", status: "active" },
      { id: "connection-2", provider: "vercel", status: "active" },
    ] as never);
    let activeLookups = 0;
    let maxActiveLookups = 0;
    vi.mocked(identifyToken).mockImplementation(async () => {
      activeLookups += 1;
      maxActiveLookups = Math.max(maxActiveLookups, activeLookups);
      await new Promise((resolve) => setTimeout(resolve, 20));
      activeLookups -= 1;
      return { scopes: [scope] } as never;
    });

    expect(await linkCheckFor("user-1", { url: "https://not-owned.example/build", expectText: "Build 54" }, site())).toMatchObject({
      status: null,
      state: "not_your_site",
    });
    expect(maxActiveLookups).toBe(2);
    expect(storedVercelScopes).toHaveBeenCalledTimes(2);
    expect(identifyToken).toHaveBeenCalledTimes(2);
  });
});
