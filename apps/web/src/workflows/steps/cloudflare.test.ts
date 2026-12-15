/**
 * #92 Part 3: Cloudflare sync. startSync accepts the provider; the inventory step
 * upserts rows, marks a Worker Cloudflare stopped returning as gone (never deleted),
 * and marks the connection broken on 401. Fake database, mocked fetch fixtures.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  conn: null as Record<string, unknown> | null,
  existing: [] as { id: string; externalKey: string; kind: string; status: string | null; attributes: Record<string, unknown> }[],
  upserts: [] as { externalKey: string; kind: string; attributes: Record<string, unknown>; status?: string | null }[],
  edges: [] as { fromNodeId: string; toNodeId: string; kind: string }[],
  updates: [] as { table: string; set: Record<string, unknown> }[],
  deletes: 0,
  errored: [] as string[],
  started: [] as unknown[],
}));

vi.mock("workflow", () => ({
  FatalError: class FatalError extends Error {},
  RetryableError: class RetryableError extends Error {},
}));
vi.mock("workflow/api", () => ({ start: async (fn: unknown, args: unknown[]) => { m.started.push({ fn, args }); return { runId: "wf-1" }; } }));
vi.mock("@/lib/audit", () => ({ appendAudit: async () => {} }));
vi.mock("@/lib/graph", () => ({
  upsertNode: async (n: { externalKey: string; kind: string; attributes: Record<string, unknown>; status?: string | null }) => { m.upserts.push(n); return `node:${n.externalKey}`; },
  upsertEdge: async (e: { fromNodeId: string; toNodeId: string; kind: string }) => { m.edges.push(e); },
}));
vi.mock("@/lib/connections", () => ({
  getConnection: async () => m.conn,
  getAccessToken: async () => "cf-fixture-token-abcdefghijklmnop",
  markConnectionErrored: async (_c: unknown, reason: string) => { m.errored.push(reason); },
}));
vi.mock("@/db", async (original) => {
  const real = await original<typeof import("@/db")>();
  const name = (t: unknown) => (t === real.schema.connections ? "connections" : t === real.schema.syncRuns ? "sync_runs" : t === real.schema.nodes ? "nodes" : "other");
  const chain = (rows: unknown[]) => {
    const p = Promise.resolve(rows) as Promise<unknown[]> & Record<string, unknown>;
    for (const k of ["where", "orderBy", "limit", "from"]) p[k] = () => chain(rows);
    return p;
  };
  return {
    ...real,
    getDb: () => ({
      select: () => ({ from: (t: unknown) => chain(name(t) === "nodes" ? m.existing : []) }),
      insert: () => ({ values: () => ({ returning: async () => [{ id: "run-1" }] }) }),
      update: (t: unknown) => ({ set: (s: Record<string, unknown>) => ({ where: async () => { m.updates.push({ table: name(t), set: s }); } }) }),
      delete: () => { m.deletes += 1; return { where: async () => {} }; },
    }),
  };
});

import { startSync } from "@/lib/sync";
import { syncCloudflareInventory } from "./cloudflare";

const BASE = "https://api.cloudflare.com/client/v4";
let routes: Record<string, { status?: number; body: unknown }>;
const ok = (result: unknown) => ({ body: { success: true, result, result_info: { page: 1, total_pages: 1 } } });

beforeEach(() => {
  m.conn = { id: "conn-1", userId: "user-1", provider: "cloudflare", status: "active", scopes: [], display: "Acme", lastSyncedAt: null };
  m.existing = [];
  m.upserts = [];
  m.edges = [];
  m.updates = [];
  m.deletes = 0;
  m.errored = [];
  m.started = [];
  routes = {
    "/user/tokens/verify": ok({ id: "tok-1", status: "active" }),
    "/user/tokens/tok-1": { status: 403, body: { success: false } },
    "/accounts?page=1&per_page=50": ok([{ id: "acc-1", name: "Acme" }]),
    "/accounts/acc-1": ok({ id: "acc-1", name: "Acme" }),
    "/accounts/acc-1/workers/scripts?page=1&per_page=50": ok([{ id: "api-worker", modified_on: "2026-12-01T00:00:00Z" }]),
    "/accounts/acc-1/pages/projects?page=1&per_page=10": ok([]),
    "/zones?account.id=acc-1&page=1&per_page=50": ok([]),
  };
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const hit = routes[String(input).slice(BASE.length)];
    return new Response(JSON.stringify(hit?.body ?? { success: false }), { status: hit ? (hit.status ?? 200) : 404 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("startSync for cloudflare", () => {
  it("accepts a Cloudflare connection and starts its inventory workflow", async () => {
    const r = await startSync(m.conn as never, "user:user-1");
    expect(r).toEqual({ syncRunId: "run-1", workflowRunId: "wf-1" });
    expect(m.started).toHaveLength(1);
    expect((m.started[0] as { fn: { name: string } }).fn.name).toBe("cloudflareInventory");
  });
});

describe("syncCloudflareInventory", () => {
  it("upserts the rows, marks a removed Worker gone without deleting it, and records a good sync", async () => {
    m.existing = [
      { id: "n-old", kind: "project", externalKey: "cloudflare:worker:acc-1/old-worker", status: "live", attributes: { provider: "cloudflare", connection_id: "conn-1" } },
      { id: "n-api", kind: "project", externalKey: "cloudflare:worker:acc-1/api-worker", status: "live", attributes: { provider: "cloudflare", connection_id: "conn-1" } },
      { id: "n-other", kind: "project", externalKey: "cloudflare:worker:acc-9/theirs", status: "live", attributes: { provider: "cloudflare", connection_id: "conn-OTHER" } },
    ];
    const r = await syncCloudflareInventory("conn-1", "run-1");
    expect(r).toMatchObject({ rows: 2, gone: 1 });
    expect(m.upserts.map((u) => u.externalKey).sort()).toEqual(["cloudflare:account:acc-1", "cloudflare:worker:acc-1/api-worker"]);
    expect(m.upserts.every((u) => u.attributes.connection_id === "conn-1")).toBe(true);
    expect(m.edges).toContainEqual(expect.objectContaining({ fromNodeId: "node:cloudflare:account:acc-1", toNodeId: "node:cloudflare:worker:acc-1/api-worker", kind: "owns" }));

    const gone = m.updates.filter((u) => u.table === "nodes");
    expect(gone).toHaveLength(1);
    expect(gone[0].set.status).toBe("gone");
    expect((gone[0].set.attributes as Record<string, unknown>).gone_at).toEqual(expect.any(String));
    expect(m.deletes).toBe(0);

    expect(m.updates.find((u) => u.table === "connections")?.set.lastSyncedAt).toBeInstanceOf(Date);
    expect(m.updates.find((u) => u.table === "sync_runs")?.set).toMatchObject({ phase: "done", error: null });
    expect(m.errored).toEqual([]);
  });

  it("marks the connection broken on 401", async () => {
    routes["/user/tokens/verify"] = { status: 401, body: { success: false } };
    await expect(syncCloudflareInventory("conn-1", "run-1")).rejects.toThrow(/no longer works/);
    expect(m.errored).toEqual(["Cloudflare token no longer works"]);
    expect(m.upserts).toEqual([]);
    expect(m.deletes).toBe(0);
  });

  it("marks the connection broken when an inventory read answers 403", async () => {
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = { status: 403, body: { success: false } };
    await expect(syncCloudflareInventory("conn-1", "run-1")).rejects.toThrow(/no longer works/);
    expect(m.errored).toEqual(["Cloudflare token no longer works"]);
  });
});

describe("syncCloudflareInventory, round 2", () => {
  it("marks nothing gone when a page of the inventory failed", async () => {
    // Page 1 is full with no total_pages, so page 2 is needed; page 2 answers 500.
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = { body: { success: true, result: Array.from({ length: 50 }, (_, i) => ({ id: `w-${i}` })), result_info: { per_page: 50, count: 50 } } };
    routes["/accounts/acc-1/workers/scripts?page=2&per_page=50"] = { status: 500, body: { success: false } };
    m.existing = [
      { id: "n-old", kind: "project", externalKey: "cloudflare:worker:acc-1/on-page-2", status: "live", attributes: { provider: "cloudflare", connection_id: "conn-1" } },
    ];
    const r = await syncCloudflareInventory("conn-1", "run-1");
    expect(r).toMatchObject({ gone: 0, complete: false });
    expect(m.updates.filter((u) => u.table === "nodes")).toEqual([]);
    expect(m.deletes).toBe(0);
    expect(m.upserts.filter((u) => u.externalKey.startsWith("cloudflare:worker:"))).toHaveLength(50);
  });

  it("hangs a Pages deployment off its project with a deploys edge", async () => {
    routes["/accounts/acc-1/pages/projects?page=1&per_page=10"] = ok([{ name: "blog", latest_deployment: { id: "dep-bad", environment: "production", created_on: "2026-12-03T00:00:00Z", latest_stage: { name: "build", status: "failure" } } }]);
    await syncCloudflareInventory("conn-1", "run-1");
    expect(m.edges).toContainEqual(expect.objectContaining({ fromNodeId: "node:cloudflare:pages:acc-1/blog", toNodeId: "node:cloudflare:pages-deploy:acc-1/blog/dep-bad", kind: "deploys" }));
  });
});

describe("syncCloudflareInventory, round 3", () => {
  const priorRows = () => [
    { id: "n-old", kind: "project", externalKey: "cloudflare:worker:acc-1/old-worker", status: "live", attributes: { provider: "cloudflare", connection_id: "conn-1" } },
    { id: "n-acc2", kind: "provider_account", externalKey: "cloudflare:account:acc-2", status: "active", attributes: { provider: "cloudflare", connection_id: "conn-1" } },
    { id: "n-acc2-w", kind: "project", externalKey: "cloudflare:worker:acc-2/side-worker", status: "live", attributes: { provider: "cloudflare", connection_id: "conn-1" } },
  ];

  it("marks nothing gone when page 2 of the account list fails", async () => {
    routes["/accounts?page=1&per_page=50"] = { body: { success: true, result: [{ id: "acc-1", name: "Acme" }], result_info: { page: 1, per_page: 1, total_pages: 2 } } };
    routes["/accounts?page=2&per_page=50"] = { status: 500, body: { success: false } };
    m.existing = priorRows();
    const r = await syncCloudflareInventory("conn-1", "run-1");
    expect(r).toMatchObject({ gone: 0, complete: false });
    expect(m.updates.filter((u) => u.table === "nodes")).toEqual([]);
    expect(m.deletes).toBe(0);
    expect(m.upserts.map((u) => u.externalKey)).toContain("cloudflare:worker:acc-1/api-worker");
  });

  it("marks nothing gone when the account list's page 2 says success but sends no result", async () => {
    routes["/accounts?page=1&per_page=50"] = { body: { success: true, result: [{ id: "acc-1", name: "Acme" }], result_info: { page: 1, per_page: 1, total_pages: 2 } } };
    routes["/accounts?page=2&per_page=50"] = { body: { success: true } };
    m.existing = priorRows();
    const r = await syncCloudflareInventory("conn-1", "run-1");
    expect(r).toMatchObject({ gone: 0, complete: false });
    expect(m.updates.filter((u) => u.table === "nodes")).toEqual([]);
    expect(m.deletes).toBe(0);
  });

  it("marks nothing gone when a Workers page says success but sends no result", async () => {
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = { body: { success: true, result: Array.from({ length: 50 }, (_, i) => ({ id: `w-${i}` })), result_info: { per_page: 50, count: 50 } } };
    routes["/accounts/acc-1/workers/scripts?page=2&per_page=50"] = { body: { success: true } };
    m.existing = priorRows().slice(0, 1);
    const r = await syncCloudflareInventory("conn-1", "run-1");
    expect(r).toMatchObject({ gone: 0, complete: false });
    expect(m.updates.filter((u) => u.table === "nodes")).toEqual([]);
    expect(m.deletes).toBe(0);
  });

  it("guard: a real empty Workers page 2 is a complete read, so a removed Worker is marked gone", async () => {
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = { body: { success: true, result: Array.from({ length: 50 }, (_, i) => ({ id: `w-${i}` })), result_info: { per_page: 50, count: 50 } } };
    routes["/accounts/acc-1/workers/scripts?page=2&per_page=50"] = { body: { success: true, result: [], result_info: { per_page: 50, count: 0 } } };
    m.existing = priorRows().slice(0, 1);
    const r = await syncCloudflareInventory("conn-1", "run-1");
    expect(r).toMatchObject({ gone: 1, complete: true });
  });
});

describe("syncCloudflareInventory, round 4", () => {
  const MSG = "Cloudflare did not return every page, so nothing was marked gone.";
  const fullPage = { body: { success: true, result: Array.from({ length: 50 }, (_, i) => ({ id: `w-${i}` })), result_info: { per_page: 50, count: 50 } } };
  const priorWorker = () => [{ id: "n-old", kind: "project", externalKey: "cloudflare:worker:acc-1/old-worker", status: "live", attributes: { provider: "cloudflare", connection_id: "conn-1" } }];

  it("r4: an incomplete inventory writes the fixed text on the run and the connection and marks nothing gone", async () => {
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = fullPage;
    routes["/accounts/acc-1/workers/scripts?page=2&per_page=50"] = fullPage;
    m.existing = priorWorker();
    const r = await syncCloudflareInventory("conn-1", "run-1");
    expect(r).toMatchObject({ gone: 0, complete: false });
    expect(m.updates.filter((u) => u.table === "nodes")).toEqual([]);
    expect(m.updates.find((u) => u.table === "sync_runs")?.set).toMatchObject({ phase: "done", error: MSG });
    expect(m.updates.find((u) => u.table === "connections")?.set).toMatchObject({ statusReason: MSG });
  });

  it("r4 guard: a complete inventory still writes error null and statusReason null", async () => {
    await syncCloudflareInventory("conn-1", "run-1");
    expect(m.updates.find((u) => u.table === "sync_runs")?.set).toMatchObject({ error: null });
    expect(m.updates.find((u) => u.table === "connections")?.set).toMatchObject({ statusReason: null });
  });
});
