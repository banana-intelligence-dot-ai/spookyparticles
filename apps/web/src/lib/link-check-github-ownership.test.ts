import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/incidents", () => ({ incidentsFor: vi.fn() }));
vi.mock("@/lib/projects", () => ({ projectsFor: vi.fn() }));
vi.mock("@/lib/connections", () => ({ listConnectionsWithSync: vi.fn() }));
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
  vi.mocked(listConnectionsWithSync).mockResolvedValue([{ provider: "vercel", status: "active" }] as never);
});

describe("linkCheckFor ownership from Vercel only", () => {
  it("does not trust a Vercel-looking deployment URL read from GitHub", async () => {
    const url = "https://site-git-main-owner.vercel.app/preview";
    vi.mocked(projectsFor).mockResolvedValue({
      projects: [{
        name: "owner/site",
        kind: "repo",
        host: null,
        productionUrl: null,
        aliasHosts: [],
        deployments: [{
          environment: "Preview",
          url: "https://site-git-main-owner.vercel.app",
          provider: "Vercel",
          creator: "vercel[bot]",
        }],
      }],
    } as never);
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

  it("does not trust a GitHub environment URL when the user has no Vercel connection", async () => {
    vi.mocked(listConnectionsWithSync).mockResolvedValue([]);
    const url = "https://preview.attacker.example/build";
    vi.mocked(projectsFor).mockResolvedValue({
      projects: [{
        name: "owner/site",
        kind: "repo",
        host: null,
        productionUrl: "https://preview.attacker.example",
        aliasHosts: [],
        deployments: [{
          environment: "github-pages",
          url: "https://preview.attacker.example",
          provider: "GitHub Pages",
          creator: "someone-else",
        }],
      }],
    } as never);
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
