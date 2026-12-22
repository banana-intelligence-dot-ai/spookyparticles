import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SITE_ID = "3970e0fe-8564-4903-9a55-c5f8de49fb8b";
const ORIGIN = "https://api.netlify.com";

const m = vi.hoisted(() => ({
  existing: [] as Array<Record<string, unknown>>,
  updates: [] as Array<{ table: string; value: Record<string, unknown> }>,
}));

vi.mock("workflow", () => ({
  FatalError: class FatalError extends Error {},
  RetryableError: class RetryableError extends Error {},
}));
vi.mock("@/lib/connections", () => ({
  getConnection: async () => ({
    id: "conn-netlify",
    userId: "user-1",
    provider: "netlify",
    status: "active",
  }),
  getAccessToken: async () => "netlify-test-token",
  markConnectionErrored: async () => {},
}));
vi.mock("@/lib/graph", () => ({
  upsertNode: async (row: Record<string, unknown>) => `node:${String(row.externalKey)}`,
  upsertEdge: async () => {},
}));
vi.mock("@/db", async (original) => {
  const real = await original<typeof import("@/db")>();
  const tableName = (table: unknown) => table === real.schema.nodes
    ? "nodes"
    : table === real.schema.connections
      ? "connections"
      : table === real.schema.syncRuns
        ? "sync_runs"
        : "other";
  const chain = (rows: unknown[]) => {
    const promise = Promise.resolve(rows) as Promise<unknown[]> & Record<string, unknown>;
    promise.where = () => chain(rows);
    return promise;
  };
  return {
    ...real,
    getDb: () => ({
      select: () => ({ from: (table: unknown) => chain(tableName(table) === "nodes" ? m.existing : []) }),
      update: (table: unknown) => ({
        set: (value: Record<string, unknown>) => ({
          where: async () => { m.updates.push({ table: tableName(table), value }); },
        }),
      }),
    }),
  };
});

import { syncNetlifyInventory } from "./netlify";

let routes: Record<string, { body: unknown; headers?: Record<string, string> }>;

beforeEach(() => {
  routes = {
    "/api/v1/user": { body: { id: "team-1", full_name: "Acme" } },
    "/api/v1/accounts": { body: [{ id: "team-1", slug: "acme", name: "Acme" }] },
  };
  m.existing = [{
    id: "old",
    kind: "project",
    externalKey: "netlify:site:old",
    status: "success",
    attributes: { connection_id: "conn-netlify" },
  }];
  m.updates = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const hit = routes[String(input).slice(ORIGIN.length)];
    return new Response(JSON.stringify(hit?.body ?? { message: "missing" }), {
      status: hit ? 200 : 404,
      headers: hit?.headers,
    });
  }));
});

afterEach(() => vi.unstubAllGlobals());

describe("incomplete Netlify responses", () => {
  it("keeps prior nodes present for invalid rows and an empty page claiming a next page", async () => {
    const cases = [
      () => {
        routes["/api/v1/sites?page=1&per_page=100"] = { body: [{ id: "not-a-site-uuid" }] };
      },
      () => {
        routes["/api/v1/sites?page=1&per_page=100"] = { body: [{ id: SITE_ID, name: "web" }] };
        routes[`/api/v1/sites/${SITE_ID}/deploys?page=1&per_page=20`] = { body: [{ state: "ready" }] };
      },
      () => {
        routes["/api/v1/sites?page=1&per_page=100"] = {
          body: [],
          headers: { link: '<https://api.netlify.com/api/v1/sites?page=2>; rel="next"' },
        };
      },
    ];

    for (const [index, arrange] of cases.entries()) {
      routes = {
        "/api/v1/user": { body: { id: "team-1", full_name: "Acme" } },
        "/api/v1/accounts": { body: [{ id: "team-1", slug: "acme", name: "Acme" }] },
      };
      m.updates = [];
      arrange();

      const result = await syncNetlifyInventory("conn-netlify", `run-${index}`);

      expect(result).toMatchObject({ complete: false, gone: 0 });
      expect(m.updates.filter(({ table, value }) => table === "nodes" && value.status === "gone")).toEqual([]);
    }
  });
});
