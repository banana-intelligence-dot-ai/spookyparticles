import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

const m = vi.hoisted(() => ({
  connection: {
    id: "conn-netlify",
    userId: "user-1",
    provider: "netlify",
    status: "active",
  },
  existing: [] as Array<Record<string, unknown>>,
  edges: [] as Array<Record<string, unknown>>,
  selects: [] as Array<{ sql: string; params: unknown[] }>,
  updates: [] as Array<{ table: string; value: Record<string, unknown>; sql: string; params: unknown[] }>,
}));

vi.mock("workflow", () => ({
  FatalError: class FatalError extends Error {},
  RetryableError: class RetryableError extends Error {},
}));
vi.mock("@/lib/connections", () => ({
  getConnection: async () => m.connection,
  getAccessToken: async () => "netlify-test-token",
  markConnectionErrored: async () => {},
}));
vi.mock("@/lib/hosts/netlify", () => ({
  NetlifyApiError: class NetlifyApiError extends Error {},
  netlify: {
    verify: async () => ({ ok: true, accountIds: ["team-1"], label: "Acme" }),
    inventory: async () => ({
      complete: true,
      history: [],
      rows: [{
        kind: "project",
        externalKey: "netlify:site:site-1",
        name: "web",
        parentKey: null,
        attributes: { repo_provider: "github", repo_path: "owner/repo" },
        status: "live",
        lastActivityAt: null,
      }],
    }),
  },
}));
vi.mock("@/lib/graph", () => ({
  upsertNode: async () => "netlify-project",
  upsertEdge: async (edge: Record<string, unknown>) => { m.edges.push(edge); },
}));
vi.mock("@/db", async (original) => {
  const real = await original<typeof import("@/db")>();
  const dialect = new PgDialect();
  const tableName = (table: unknown) => table === real.schema.nodes ? "nodes" : table === real.schema.connections ? "connections" : table === real.schema.syncRuns ? "sync_runs" : "other";
  const chain = (rows: Array<Record<string, unknown>>, isNodeSelect = false) => {
    const promise = Promise.resolve(rows) as Promise<Array<Record<string, unknown>>> & Record<string, unknown>;
    promise.where = (condition: never) => {
      const query = dialect.sqlToQuery(condition);
      if (isNodeSelect) m.selects.push(query);
      const scoped = isNodeSelect && query.sql.includes('"nodes"."user_id"') && query.params.includes(m.connection.userId)
        ? rows.filter((row) => row.userId === m.connection.userId)
        : rows;
      return chain(scoped);
    };
    return promise;
  };
  return {
    ...real,
    getDb: () => ({
      select: () => ({
        from: (table: unknown) => chain(table === real.schema.nodes ? m.existing : [], table === real.schema.nodes),
      }),
      update: (table: unknown) => ({ set: (value: Record<string, unknown>) => ({ where: async (condition: never) => {
        const query = dialect.sqlToQuery(condition);
        m.updates.push({ table: tableName(table), value, ...query });
      } }) }),
    }),
  };
});

import { syncNetlifyInventory } from "./netlify";

beforeEach(() => {
  m.edges = [];
  m.selects = [];
  m.updates = [];
  m.existing = [
    { id: "repo-other", userId: "user-2", kind: "repo", externalKey: "github:owner/repo", name: "owner/repo", attributes: { full_name: "owner/repo" } },
    { id: "repo-owner", userId: "user-1", kind: "repo", externalKey: "github:owner/repo", name: "owner/repo", attributes: { full_name: "owner/repo" } },
    { id: "stale-other", userId: "user-2", kind: "project", externalKey: "netlify:site:old-other", status: "success", attributes: { connection_id: "conn-netlify" } },
    { id: "stale-owner", userId: "user-1", kind: "project", externalKey: "netlify:site:old-owner", status: "success", attributes: { connection_id: "conn-netlify" } },
  ];
});

describe("Netlify tenant isolation", () => {
  it("links a site only to the connection owner's matching repository", async () => {
    await syncNetlifyInventory("conn-netlify", "run-1");

    expect(m.selects).toHaveLength(1);
    expect(m.selects[0].sql).toContain('"nodes"."user_id"');
    expect(m.selects[0].params).toContain("user-1");
    expect(m.edges).toContainEqual(expect.objectContaining({ fromNodeId: "repo-owner", kind: "hosted_on" }));
    expect(m.edges).not.toContainEqual(expect.objectContaining({ fromNodeId: "repo-other" }));
  });

  it("marks only the owner's gone nodes and scopes connection and sync run updates to that owner", async () => {
    await syncNetlifyInventory("conn-netlify", "run-1");

    const gone = m.updates.filter((update) => update.table === "nodes" && update.value.status === "gone");
    expect(gone).toHaveLength(1);
    expect(gone[0].params).toEqual(expect.arrayContaining(["stale-owner", "user-1"]));
    expect(gone[0].params).not.toContain("stale-other");

    const connection = m.updates.find((update) => update.table === "connections");
    expect(connection?.sql).toContain('"connections"."id"');
    expect(connection?.sql).toContain('"connections"."user_id"');
    expect(connection?.params).toEqual(expect.arrayContaining(["conn-netlify", "user-1"]));

    const syncRun = m.updates.find((update) => update.table === "sync_runs");
    expect(syncRun?.sql).toContain('"sync_runs"."id"');
    expect(syncRun?.sql).toContain('"sync_runs"."connection_id"');
    expect(syncRun?.params).toEqual(expect.arrayContaining(["run-1", "conn-netlify"]));
  });
});
