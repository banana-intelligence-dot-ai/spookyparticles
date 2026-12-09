import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/incidents", () => ({ incidentsFor: vi.fn() }));
vi.mock("@/lib/projects", () => ({ projectsFor: vi.fn() }));
vi.mock("@/lib/connections", () => ({ listConnectionsWithSync: vi.fn() }));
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

function noActiveVercelConnection() {
  const rows = Object.assign(Promise.resolve([]), { limit: vi.fn(async () => []) });
  return { select: vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn(() => rows) })) })) };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(noActiveVercelConnection() as never);
  vi.mocked(projectsFor).mockResolvedValue({
    projects: [{
      name: "owner/stale-site",
      kind: "host",
      host: "Vercel",
      productionUrl: "https://stale.example",
      vercelUrls: ["https://stale.example"],
      aliasHosts: ["stale.example"],
      deployments: [],
    }],
  } as never);
});

describe("linkCheckFor with stale Vercel project records", () => {
  it.each([
    ["missing", []],
    ["revoked", [{ id: "connection-1", provider: "vercel", status: "revoked" }]],
    ["expired", [{ id: "connection-1", provider: "vercel", status: "errored", statusReason: "Expired" }]],
  ])("does not trust a stored Vercel host when the connection is %s", async (_state, connections) => {
    vi.mocked(listConnectionsWithSync).mockResolvedValue(connections as never);
    const url = "https://stale.example/build";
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
