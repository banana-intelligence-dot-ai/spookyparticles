import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "nfp_SENTINEL_never_store_or_print_0123456789";
const SITE_ID = "3970e0fe-8564-4903-9a55-c5f8de49fb8b";
const ORIGIN = "https://api.netlify.com";

const m = vi.hoisted(() => ({
  connection: null as Record<string, unknown> | null,
  existing: [] as Array<Record<string, unknown>>,
  upserts: [] as Array<Record<string, unknown>>,
  edges: [] as Array<Record<string, unknown>>,
  updates: [] as Array<{ table: string; value: Record<string, unknown> }>,
  deletes: 0,
  errors: [] as string[],
  recordProductionDeploys: vi.fn(async () => {}),
}));

class TestFatalError extends Error {}
class TestRetryableError extends Error {
  constructor(message: string, readonly options?: { retryAfter?: number }) { super(message); }
}

vi.mock("workflow", () => ({ FatalError: TestFatalError, RetryableError: TestRetryableError }));
vi.mock("@/lib/connections", () => ({
  getConnection: async () => m.connection,
  getAccessToken: async () => TOKEN,
  markConnectionErrored: async (_connection: unknown, reason: string) => { m.errors.push(reason); },
}));
vi.mock("@/lib/graph", () => ({
  upsertNode: async (row: Record<string, unknown>) => {
    m.upserts.push(row);
    return `node:${String(row.externalKey)}`;
  },
  upsertEdge: async (edge: Record<string, unknown>) => { m.edges.push(edge); },
}));
vi.mock("@/lib/commit-outcome", () => ({ recordProductionDeploys: m.recordProductionDeploys }));
vi.mock("@/db", async (original) => {
  const real = await original<typeof import("@/db")>();
  const tableName = (table: unknown) => table === real.schema.nodes ? "nodes" : table === real.schema.edges ? "edges" : table === real.schema.connections ? "connections" : table === real.schema.syncRuns ? "sync_runs" : "other";
  const chain = (rows: unknown[]) => {
    const promise = Promise.resolve(rows) as Promise<unknown[]> & Record<string, unknown>;
    for (const key of ["where", "orderBy", "limit", "from"]) promise[key] = () => chain(rows);
    return promise;
  };
  return {
    ...real,
    getDb: () => ({
      select: () => ({ from: (table: unknown) => chain(tableName(table) === "nodes" ? m.existing : []) }),
      update: (table: unknown) => ({ set: (value: Record<string, unknown>) => ({ where: async () => { m.updates.push({ table: tableName(table), value }); } }) }),
      delete: () => { m.deletes += 1; return { where: async () => {} }; },
    }),
  };
});

import { syncNetlifyInventory } from "./netlify";

let routes: Record<string, { status?: number; body: unknown; headers?: Record<string, string> }>;

beforeEach(() => {
  m.connection = {
    id: "conn-netlify",
    userId: "user-1",
    provider: "netlify",
    status: "active",
    statusReason: null,
    encryptedAccessToken: "ciphertext-that-stays",
    encryptedRefreshToken: null,
  };
  m.existing = [];
  m.upserts = [];
  m.edges = [];
  m.updates = [];
  m.deletes = 0;
  m.errors = [];
  m.recordProductionDeploys.mockClear();
  routes = {};
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const path = String(input).slice(ORIGIN.length);
    const hit = routes[path];
    return new Response(JSON.stringify(hit?.body ?? { message: "missing" }), {
      status: hit?.status ?? (hit ? 200 : 404),
      headers: hit?.headers,
    });
  }));
});

afterEach(() => vi.unstubAllGlobals());

const identity = () => {
  routes["/api/v1/user"] = { body: { id: "team-1", full_name: "Acme", billing_email: "x@sentinel.test", email: "x@sentinel.test", owner: "x@sentinel.test" } };
  routes["/api/v1/accounts"] = { body: [{ id: "team-1", slug: "acme", name: "Acme", billing_email: "x@sentinel.test", email: "x@sentinel.test", owner: "x@sentinel.test" }] };
};
const oneSite = () => {
  routes["/api/v1/sites?page=1&per_page=100"] = { body: [{
    id: SITE_ID,
    name: "web",
    account_id: "team-1",
    account_name: "Acme",
    account_slug: "acme",
    ssl_url: "https://web.example.test",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
    repo: { provider: "github", repo_path: "owner/repo", repo_branch: "main", private: true },
    notification_email: "private@example.test",
    billing_email: "x@sentinel.test",
    email: "x@sentinel.test",
    owner: "x@sentinel.test",
    env: { SECRET: TOKEN },
    access_token: TOKEN,
  }] };
};

describe("syncNetlifyInventory", () => {
  it("a Netlify 401 marks the connection needing reconnect without deleting ciphertext sites deploys or edges", async () => {
    routes["/api/v1/user"] = routes["/api/v1/accounts"] = { status: 401, body: { message: `bad ${TOKEN}` } };
    m.existing = [
      { id: "site", kind: "project", externalKey: `netlify:site:${SITE_ID}`, attributes: { connection_id: "conn-netlify" } },
      { id: "deploy", kind: "deployment", externalKey: "netlify:deploy:old", attributes: { connection_id: "conn-netlify" } },
    ];
    await expect(syncNetlifyInventory("conn-netlify", "run-1")).rejects.toThrow(/reconnect/i);
    expect(m.errors).toEqual(["Netlify token no longer works. Reconnect Netlify."]);
    expect(m.deletes).toBe(0);
    expect(m.upserts).toEqual([]);
    expect(m.edges).toEqual([]);
    expect(m.connection?.encryptedAccessToken).toBe("ciphertext-that-stays");
    expect(JSON.stringify(m.errors)).not.toContain(TOKEN);
  });

  it("a Netlify 429 retries at the provider reset and other incomplete reads mark nothing gone", async () => {
    routes["/api/v1/user"] = routes["/api/v1/accounts"] = { status: 429, body: { message: "busy" }, headers: { "retry-after": "7" } };
    const retryAfter = await syncNetlifyInventory("conn-netlify", "run-retry-after").catch((error) => error as TestRetryableError);
    expect(retryAfter).toBeInstanceOf(TestRetryableError);
    expect(retryAfter.options?.retryAfter).toBe(7_000);

    const reset = Math.floor(Date.now() / 1000) + 30;
    routes["/api/v1/user"] = routes["/api/v1/accounts"] = { status: 429, body: { message: "busy" }, headers: { "x-ratelimit-reset": String(reset) } };
    const rateLimited = await syncNetlifyInventory("conn-netlify", "run-1").catch((error) => error as TestRetryableError);
    expect(rateLimited).toBeInstanceOf(TestRetryableError);
    expect(rateLimited.options?.retryAfter).toBeGreaterThan(0);
    expect(rateLimited.options?.retryAfter).toBeLessThanOrEqual(31_000);

    routes["/api/v1/user"] = routes["/api/v1/accounts"] = { status: 429, body: { message: "busy" } };
    const fallback = await syncNetlifyInventory("conn-netlify", "run-fallback").catch((error) => error as TestRetryableError);
    expect(fallback).toBeInstanceOf(TestRetryableError);
    expect(fallback.options?.retryAfter).toBe(60_000);

    identity();
    oneSite();
    routes[`/api/v1/sites/${SITE_ID}/deploys?page=1&per_page=20`] = { status: 500, body: { message: "temporary" } };
    m.existing = [{ id: "old", kind: "deployment", externalKey: "netlify:deploy:old", status: "success", attributes: { connection_id: "conn-netlify" } }];
    const incomplete = await syncNetlifyInventory("conn-netlify", "run-2");
    expect(incomplete).toMatchObject({ complete: false, gone: 0 });
    expect(m.updates.filter(({ table, value }) => table === "nodes" && value.status === "gone")).toEqual([]);
    expect(m.deletes).toBe(0);
  });

  it("Netlify sync maps teams sites repository links and current deploy slots without storing response secrets", async () => {
    identity();
    oneSite();
    routes[`/api/v1/sites/${SITE_ID}/deploys?page=1&per_page=20`] = { body: [
      { id: "deploy-production", state: "ready", context: "production", branch: "main", commit_ref: "abcdef0123456789", deploy_ssl_url: "https://web.example.test", created_at: "2026-12-20T03:00:00Z", published_at: "2026-12-20T03:02:00Z", access_token: TOKEN, billing_email: "x@sentinel.test", email: "x@sentinel.test", owner: "x@sentinel.test" },
      { id: "deploy-preview", state: "error", context: "deploy-preview", branch: "feature", commit_ref: "bbbbbbb123456789", deploy_ssl_url: "https://preview.example.test", created_at: "2026-12-20T02:00:00Z", error_message: "build failed" },
      { id: "deploy-branch", state: "building", context: "branch-deploy", branch: "staging", commit_ref: "ccccccc123456789", deploy_ssl_url: "https://branch.example.test", created_at: "2026-12-20T01:00:00Z" },
      { id: "deploy-old", state: "rejected", context: "production", branch: "main", commit_ref: "ddddddd123456789", created_at: "2026-12-19T00:00:00Z" },
    ] };
    m.existing = [{ id: "repo-1", kind: "repo", name: "owner/repo", externalKey: "github:owner/repo", attributes: { full_name: "owner/repo" } }];

    const result = await syncNetlifyInventory("conn-netlify", "run-1");
    expect(result).toMatchObject({ complete: true, gone: 0 });
    expect(m.upserts.some((row) => row.kind === "provider_account" && row.name === "Acme (Netlify)")).toBe(true);
    expect(m.upserts.some((row) => row.kind === "project" && row.name === "web")).toBe(true);
    const deployments = m.upserts.filter((row) => row.kind === "deployment");
    expect(deployments).toHaveLength(3);
    expect(deployments.map((row) => row.status).sort()).toEqual(["failure", "in_progress", "success"]);
    expect(deployments.some((row) => String(row.externalKey).includes("deploy-old"))).toBe(false);
    expect(m.edges).toContainEqual(expect.objectContaining({ fromNodeId: "repo-1", kind: "hosted_on" }));
    expect(m.edges.filter((edge) => edge.kind === "deploys").length).toBeGreaterThanOrEqual(3);
    const stored = JSON.stringify({ upserts: m.upserts, edges: m.edges, updates: m.updates });
    for (const forbidden of [TOKEN, "private@example.test", "notification_email", "access_token", "env"]) expect(stored).not.toContain(forbidden);
    expect(stored).not.toContain("x@sentinel.test");
    expect(stored).not.toMatch(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/);
  });
});
