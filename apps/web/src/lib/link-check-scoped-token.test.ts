import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/connections", () => ({
  getAccessToken: vi.fn(async () => "scoped-token"),
  listConnectionsWithSync: vi.fn(),
}));
vi.mock("@/lib/vercel-change-gate", () => ({ storedVercelScopes: vi.fn() }));
vi.mock("@/lib/providers/vercel", () => ({
  identifyToken: vi.fn(),
  teamQuery: vi.fn(() => ({})),
  vercelGet: vi.fn(),
  VercelApiError: class VercelApiError extends Error {
    constructor(public status: number) { super(); }
  },
}));

import type { AgentViewDeps, Fetched } from "./agent-view";
import { listConnectionsWithSync } from "./connections";
import { linkCheckFor } from "./link-check";
import { identifyToken, vercelGet } from "./providers/vercel";
import { storedVercelScopes } from "./vercel-change-gate";

const host = "scoped.example";
const scope = { kind: "team", id: "scoped", slug: "scoped", name: "Scoped token" } as const;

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
    { id: "scoped-connection", provider: "vercel", status: "active" },
  ] as never);
  vi.mocked(storedVercelScopes).mockResolvedValue([{ nodeId: "account-1", scope, fingerprint: null }]);
  vi.mocked(identifyToken).mockResolvedValue({ scopes: [scope] } as never);
});

describe("linkCheckFor with a scoped Vercel token", () => {
  it("fetches an exact alias and its project with a scoped token", async () => {
    vi.mocked(vercelGet).mockImplementation(async (_token, path) => {
      if (path === "/v9/projects/p1") return { id: "p1" } as never;
      if (path === `/v9/projects/p1/domains/${host}`) return { name: host, projectId: "p1", verified: true, apexName: host } as never;
      return { alias: host, projectId: "p1", uid: "alias-1", created: "2026-12-01T00:00:00.000Z", deploymentId: "deployment-1" } as never;
    });
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${host}/build`, expectText: "Build 54" }, deps)).toMatchObject({
      status: 200,
      state: "shows",
    });
    expect(deps.get).toHaveBeenCalledOnce();
  });

  it("rejects an alias without a project ID", async () => {
    vi.mocked(vercelGet).mockResolvedValue({ alias: host, uid: "alias-1", created: "2026-12-01T00:00:00.000Z", deploymentId: "deployment-1" } as never);
    const deps = site();

    expect(await linkCheckFor("user-1", { url: `https://${host}/build`, expectText: "Build 54" }, deps)).toMatchObject({
      status: null,
      state: "not_your_site",
    });
    expect(deps.get).not.toHaveBeenCalled();
  });
});
