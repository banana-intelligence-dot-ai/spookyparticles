import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/incidents", () => ({ incidentsFor: vi.fn() }));
vi.mock("@/lib/connections", () => ({ listConnectionsWithSync: vi.fn(), getAccessToken: vi.fn(async () => "active-token") }));
vi.mock("@/lib/providers/vercel", () => ({
  identifyToken: vi.fn(async () => ({ scopes: [{ kind: "user", id: "owner-1" }] })),
  listProjects: vi.fn(async () => ({ projects: [{ id: "project-1", accountId: "owner-1" }], truncated: false })),
  listProjectDomains: vi.fn(async () => []),
  teamQuery: vi.fn(() => ({})),
  vercelGet: vi.fn(async () => ({ id: "deployment-1", url: "site-git-main-owner.vercel.app", projectId: "project-1" })),
  VercelApiError: class VercelApiError extends Error { constructor(public status: number) { super(); } },
}));
vi.mock("@/lib/findings", () => ({
  loadReceipts: vi.fn(async () => []),
  spendFor: vi.fn(async () => ({
    currency: "USD",
    monthlyCents: 0,
    personalMonthlyCents: 0,
    unknownMonthlyCents: 0,
    byCategory: [],
    otherCurrencies: [],
    subscriptions: [],
    activeCount: 0,
    lapsedCount: 0,
    unverified: 0,
  })),
  publicFinding: vi.fn(),
}));
vi.mock("@/db", async (original) => ({
  ...await original<typeof import("@/db")>(),
  getDb: vi.fn(),
}));

import { getDb, schema } from "@/db";
import type { AgentViewDeps, Fetched } from "./agent-view";
import { listConnectionsWithSync } from "./connections";
import { linkCheckFor } from "./link-check";

const userId = "user-1";
const connectionId = "connection-1";
const projectId = "project-1";
const domainId = "domain-1";
const oldSync = new Date("2026-11-30T09:05:00.000Z");
const latestSyncStarted = new Date("2026-11-30T10:00:00.000Z");
const latestSyncFinished = new Date("2026-11-30T10:05:00.000Z");

const project = {
  id: projectId,
  userId,
  kind: "project",
  externalKey: "vercel:project:site",
  name: "site",
  attributes: {
    provider: "vercel",
    scope_slug: "owner",
    connection_id: connectionId,
    production_url: "https://site.vercel.app",
  },
  status: "active",
  lastActivityAt: latestSyncStarted,
  monthlyCostCents: null,
  currency: null,
  createdAt: oldSync,
  lastSeenAt: new Date("2026-11-30T10:02:00.000Z"),
};

const staleDomain = {
  id: domainId,
  userId,
  kind: "domain",
  externalKey: "domain:stale.example",
  name: "stale.example",
  attributes: { provider: "vercel", verified: true },
  status: "verified",
  lastActivityAt: null,
  monthlyCostCents: null,
  currency: null,
  createdAt: oldSync,
  lastSeenAt: oldSync,
};

const stalePointsTo = {
  id: "edge-1",
  userId,
  fromNodeId: domainId,
  toNodeId: projectId,
  kind: "points_to",
  confidence: 1,
  provenance: { source: "vercel", call: "GET /v9/projects/site/domains", at: oldSync.toISOString() },
  createdAt: oldSync,
  lastSeenAt: oldSync,
};

function result<T>(rows: T[]) {
  const promise = Promise.resolve(rows);
  const chain = {
    where: vi.fn(() => chain),
    orderBy: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    groupBy: vi.fn(() => chain),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
  return chain;
}

function dbStub() {
  let nodeRead = 0;
  let edgeRead = 0;
  return {
    select: vi.fn(() => ({
      from: vi.fn((table) => {
        if (table === schema.nodes) {
          const rows: unknown[] = [[], [project], [staleDomain], []][nodeRead++] ?? [];
          return result(rows);
        }
        if (table === schema.edges) {
          const rows: unknown[] = [[], [stalePointsTo], []][edgeRead++] ?? [];
          return result(rows);
        }
        if (table === schema.connections) return result([{
          id: connectionId,
          userId,
          provider: "vercel",
          status: "active",
          lastSyncedAt: latestSyncFinished,
        }]);
        if (table === schema.syncRuns) return result([{
          id: "sync-latest",
          connectionId,
          phase: "done",
          error: null,
          startedAt: latestSyncStarted,
          finishedAt: latestSyncFinished,
          updatedAt: latestSyncFinished,
        }]);
        return result([]);
      }),
    })),
  };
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(dbStub() as never);
  vi.mocked(listConnectionsWithSync).mockResolvedValue([{
    id: connectionId,
    provider: "vercel",
    status: "active",
    lastSyncedAt: latestSyncFinished,
  }] as never);
});

describe("linkCheckFor Vercel domain freshness", () => {
  it("does not fetch a domain missing from the project's latest successful sync", async () => {
    const url = "https://stale.example/build";
    const deps = site();

    expect(await linkCheckFor(userId, { url, expectText: "Build 54" }, deps)).toMatchObject({
      url,
      status: null,
      state: "not_your_site",
      summary: expect.any(String),
    });
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.get).not.toHaveBeenCalled();
  });
});
