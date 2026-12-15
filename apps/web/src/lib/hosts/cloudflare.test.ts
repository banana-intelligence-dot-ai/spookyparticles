/**
 * #92 Part 1: the Cloudflare host adapter, against mocked fetch fixtures only.
 * No test here reaches api.cloudflare.com.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudflare } from "./cloudflare";

const TOKEN = "cf-fixture-token-0123456789abcdefABCDEF";
const BASE = "https://api.cloudflare.com/client/v4";

type Fixture = { status?: number; body?: unknown };
let routes: Record<string, Fixture>;
let calls: { url: string; init: RequestInit | undefined }[];

const ok = (result: unknown, result_info?: unknown): Fixture => ({ body: { success: true, errors: [], messages: [], result, ...(result_info ? { result_info } : {}) } });
const fail = (status: number): Fixture => ({ status, body: { success: false, errors: [{ code: 1000, message: "nope" }], result: null } });

beforeEach(() => {
  calls = [];
  routes = {};
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const path = url.startsWith(BASE) ? url.slice(BASE.length) : url;
    const hit = routes[path];
    if (!hit) return new Response(JSON.stringify({ success: false, errors: [{ message: `no fixture for ${path}` }] }), { status: 404 });
    return new Response(JSON.stringify(hit.body ?? {}), { status: hit.status ?? 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const validToken = () => {
  routes["/user/tokens/verify"] = ok({ id: "tok-1", status: "active" });
  // Reading its own policies needs API Tokens Read, which a read-only token usually lacks.
  routes["/user/tokens/tok-1"] = fail(403);
  routes["/accounts?page=1&per_page=50"] = ok([{ id: "acc-1", name: "Acme" }, { id: "acc-2", name: "Side" }], { page: 1, per_page: 50, total_pages: 1, count: 2, total_count: 2 });
};

describe("cloudflare.verify", () => {
  it("accepts a valid read token and returns its account ids", async () => {
    validToken();
    const r = await cloudflare.verify(TOKEN);
    expect(r).toEqual({ ok: true, accountIds: ["acc-1", "acc-2"], label: "Acme, Side", scopesUnverified: true });
    for (const c of calls) {
      expect(c.init?.method ?? "GET").toBe("GET");
      expect(new Headers(c.init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(c.url).not.toContain(TOKEN);
      expect(c.init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("rejects a token Cloudflare answers 401 for", async () => {
    routes["/user/tokens/verify"] = fail(401);
    const r = await cloudflare.verify(TOKEN);
    expect(r).toEqual({ ok: false, reason: "rejected" });
  });

  it("reports a token that carries an edit permission as refused", async () => {
    validToken();
    routes["/user/tokens/tok-1"] = ok({
      id: "tok-1",
      status: "active",
      policies: [
        { effect: "allow", permission_groups: [{ id: "p1", name: "Workers Scripts Read" }, { id: "p2", name: "Workers Scripts Write" }] },
      ],
    });
    const r = await cloudflare.verify(TOKEN);
    expect(r).toEqual({ ok: false, reason: "edit_permission" });
  });
});

describe("cloudflare.inventory", () => {
  it("turns 2 Workers, 1 Pages project with a failed deploy and 1 zone into rows, across 2 pages", async () => {
    routes["/accounts/acc-1"] = ok({ id: "acc-1", name: "Acme" });
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = ok(
      [{ id: "api-worker", created_on: "2026-11-01T00:00:00Z", modified_on: "2026-12-01T00:00:00Z", etag: "e1" }],
      { page: 1, per_page: 1, total_pages: 2, count: 1, total_count: 2 },
    );
    routes["/accounts/acc-1/workers/scripts?page=2&per_page=50"] = ok(
      [{ id: "cron-worker", created_on: "2026-11-02T00:00:00Z", modified_on: "2026-12-02T00:00:00Z", etag: "e2" }],
      { page: 2, per_page: 1, total_pages: 2, count: 1, total_count: 2 },
    );
    routes["/accounts/acc-1/pages/projects?page=1&per_page=10"] = ok(
      [{
        name: "blog",
        subdomain: "blog-3x.pages.dev",
        domains: ["blog-3x.pages.dev", "blog.acme.dev"],
        production_branch: "main",
        created_on: "2026-10-01T00:00:00Z",
        canonical_deployment: { id: "dep-ok", url: "https://abc.blog-3x.pages.dev", created_on: "2026-11-30T00:00:00Z" },
        latest_deployment: {
          id: "dep-bad",
          url: "https://def.blog-3x.pages.dev",
          environment: "production",
          created_on: "2026-12-03T00:00:00Z",
          latest_stage: { name: "build", status: "failure", ended_on: "2026-12-03T00:01:00Z" },
          deployment_trigger: { type: "github:push", metadata: { branch: "main", commit_hash: "abc123", commit_message: "fix" } },
        },
      }],
      { page: 1, per_page: 10, total_pages: 2, count: 1, total_count: 1 },
    );
    routes["/accounts/acc-1/pages/projects?page=2&per_page=10"] = ok([], { page: 2, per_page: 10, total_pages: 2, count: 0, total_count: 1 });
    routes["/zones?account.id=acc-1&page=1&per_page=50"] = ok(
      [{ id: "zone-9", name: "acme.dev", status: "active", paused: false, created_on: "2026-01-01T00:00:00Z", modified_on: "2026-11-01T00:00:00Z", plan: { name: "Free Website" } }],
      { page: 1, per_page: 50, total_pages: 1, count: 1, total_count: 1 },
    );

    const { rows } = await cloudflare.inventory(TOKEN, ["acc-1"]);
    const byKey = new Map(rows.map((r) => [r.externalKey, r]));
    expect([...byKey.keys()].sort()).toEqual([
      "cloudflare:account:acc-1",
      "cloudflare:pages-deploy:acc-1/blog/dep-bad",
      "cloudflare:pages:acc-1/blog",
      "cloudflare:worker:acc-1/api-worker",
      "cloudflare:worker:acc-1/cron-worker",
      "cloudflare:zone:zone-9",
    ]);
    expect(byKey.get("cloudflare:account:acc-1")).toMatchObject({ kind: "provider_account", name: "Acme (Cloudflare)", parentKey: null });
    expect(byKey.get("cloudflare:worker:acc-1/api-worker")).toMatchObject({ kind: "project", name: "api-worker", parentKey: "cloudflare:account:acc-1", attributes: { provider: "cloudflare", host_kind: "worker" } });
    const pages = byKey.get("cloudflare:pages:acc-1/blog")!;
    expect(pages).toMatchObject({ kind: "project", name: "blog", status: "failure", parentKey: "cloudflare:account:acc-1" });
    expect(pages.attributes).toMatchObject({
      provider: "cloudflare",
      host_kind: "pages",
      production_url: "https://blog-3x.pages.dev",
      production_branch: "main",
      latest_deployment: { id: "dep-bad", status: "failure", url: "https://def.blog-3x.pages.dev", branch: "main" },
      recent_failure_at: "2026-12-03T00:00:00Z",
    });
    expect(byKey.get("cloudflare:zone:zone-9")).toMatchObject({ kind: "domain", name: "acme.dev", status: "verified", attributes: { provider: "cloudflare", zone_status: "active" } });
    // Only read endpoints, and no row holds the token or an etag.
    expect(calls.every((c) => (c.init?.method ?? "GET") === "GET")).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(TOKEN);
  });

  it("runs at most 4 Cloudflare calls at a time", async () => {
    const ids = Array.from({ length: 6 }, (_, i) => `acc-${i}`);
    let inFlight = 0;
    let peak = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      const url = String(input);
      const result = /\/accounts\/acc-\d+$/.test(url) ? { id: "x", name: "X" } : [];
      return new Response(JSON.stringify({ success: true, result }), { status: 200 });
    }));
    await cloudflare.inventory(TOKEN, ids);
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
  });

  it("throws a token-free error on 403, so sync can mark the connection broken", async () => {
    routes["/accounts/acc-1"] = fail(403);
    const err = await cloudflare.inventory(TOKEN, ["acc-1"]).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 403 });
    expect(String((err as Error).message)).not.toContain(TOKEN);
  });
});

/** Round 2 (#92 r2). Every fixture is mocked; nothing here reaches api.cloudflare.com. */
const accountOnly = (id = "acc-1") => {
  routes[`/accounts/${id}`] = ok({ id, name: "Acme" });
  routes[`/accounts/${id}/pages/projects?page=1&per_page=10`] = ok([], { page: 1, per_page: 10, total_pages: 1, count: 0, total_count: 0 });
  routes[`/zones?account.id=${id}&page=1&per_page=50`] = ok([], { page: 1, per_page: 50, total_pages: 1, count: 0, total_count: 0 });
};
const workers = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: `w-${from + i}` }));

describe("cloudflare.inventory pagination (r2 Part 1)", () => {
  it("reads page 2 when total_pages is missing but page 1 came back full, and stops on the short page", async () => {
    accountOnly();
    // Only count and per_page, no total_pages: page 1 is full, so there may be more.
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = ok(workers(0, 50), { per_page: 50, count: 50 });
    routes["/accounts/acc-1/workers/scripts?page=2&per_page=50"] = ok(workers(50, 3), { per_page: 50, count: 3 });
    const { rows, complete } = await cloudflare.inventory(TOKEN, ["acc-1"]);
    expect(rows.filter((r) => r.externalKey.startsWith("cloudflare:worker:"))).toHaveLength(53);
    expect(complete).toBe(true);
    expect(calls.some((c) => c.url.includes("workers/scripts?page=3"))).toBe(false);
  });

  it("uses total_count when it is the only total sent", async () => {
    accountOnly();
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = ok(workers(0, 50), { total_count: 50 });
    const { rows, complete } = await cloudflare.inventory(TOKEN, ["acc-1"]);
    expect(rows.filter((r) => r.externalKey.startsWith("cloudflare:worker:"))).toHaveLength(50);
    expect(complete).toBe(true);
    expect(calls.some((c) => c.url.includes("workers/scripts?page=2"))).toBe(false);
  });

  it("reports the inventory incomplete when a later page fails, keeping what it read", async () => {
    accountOnly();
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = ok(workers(0, 50), { per_page: 50, count: 50 });
    routes["/accounts/acc-1/workers/scripts?page=2&per_page=50"] = fail(500);
    const { rows, complete } = await cloudflare.inventory(TOKEN, ["acc-1"]);
    expect(complete).toBe(false);
    expect(rows.filter((r) => r.externalKey.startsWith("cloudflare:worker:"))).toHaveLength(50);
  });

  it("reports the inventory incomplete when MAX_PAGES is reached", async () => {
    accountOnly();
    let next = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const path = String(input).slice(BASE.length);
      if (path.startsWith("/accounts/acc-1/workers/scripts")) {
        const body = { success: true, result: workers(next, 50), result_info: { per_page: 50, count: 50 } };
        next += 50;
        return new Response(JSON.stringify(body), { status: 200 });
      }
      const hit = routes[path];
      return new Response(JSON.stringify(hit?.body ?? { success: false }), { status: hit ? 200 : 404 });
    }));
    const { complete } = await cloudflare.inventory(TOKEN, ["acc-1"]);
    expect(complete).toBe(false);
  });
});

describe("cloudflare.verify scopes stay unverified unless policies were read", () => {
  it("is unverified when verify returns no token id", async () => {
    validToken();
    routes["/user/tokens/verify"] = ok({ status: "active" });
    const r = await cloudflare.verify(TOKEN);
    expect(r).toMatchObject({ ok: true, scopesUnverified: true });
  });

  it("is unverified when the policies come back empty", async () => {
    validToken();
    routes["/user/tokens/tok-1"] = ok({ id: "tok-1", status: "active", policies: [] });
    const r = await cloudflare.verify(TOKEN);
    expect(r).toMatchObject({ ok: true, scopesUnverified: true });
  });

  it("is verified when policies are read and all Read", async () => {
    validToken();
    routes["/user/tokens/tok-1"] = ok({ id: "tok-1", status: "active", policies: [{ effect: "allow", permission_groups: [{ id: "g1", name: "Workers Scripts Read" }] }] });
    const r = await cloudflare.verify(TOKEN);
    expect(r).not.toHaveProperty("scopesUnverified");
  });
});

describe("cloudflare.verify allow list (r2 Part 2)", () => {
  const withGroups = (names: string[]) => {
    validToken();
    routes["/user/tokens/tok-1"] = ok({ id: "tok-1", status: "active", policies: [{ effect: "allow", permission_groups: names.map((name, i) => ({ id: `g${i}`, name })) }] });
  };

  it("refuses a token whose policies include Cache Purge", async () => {
    withGroups(["Zone Read", "Cache Purge"]);
    expect(await cloudflare.verify(TOKEN)).toEqual({ ok: false, reason: "edit_permission" });
  });

  it("accepts a token whose groups all end in Read", async () => {
    withGroups(["Account Settings Read", "Workers Scripts Read", "Pages read", "Zone Read"]);
    expect(await cloudflare.verify(TOKEN)).toMatchObject({ ok: true, accountIds: ["acc-1", "acc-2"] });
  });
});

describe("cloudflare.inventory Pages deployments (r2 Part 3)", () => {
  it("emits a Pages project's failed latest deployment as a child deployment row", async () => {
    routes["/accounts/acc-1"] = ok({ id: "acc-1", name: "Acme" });
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = ok([], { total_pages: 1 });
    routes["/zones?account.id=acc-1&page=1&per_page=50"] = ok([], { total_pages: 1 });
    routes["/accounts/acc-1/pages/projects?page=1&per_page=10"] = ok([{
      name: "blog",
      subdomain: "blog-3x.pages.dev",
      latest_deployment: {
        id: "dep-bad",
        url: "https://def.blog-3x.pages.dev",
        environment: "production",
        created_on: "2026-12-03T00:00:00Z",
        latest_stage: { name: "build", status: "failure" },
        deployment_trigger: { metadata: { branch: "main", commit_hash: "abc1234def", commit_message: "fix the build" } },
      },
    }], { total_pages: 1 });
    const { rows } = await cloudflare.inventory(TOKEN, ["acc-1"]);
    const dep = rows.find((r) => r.externalKey === "cloudflare:pages-deploy:acc-1/blog/dep-bad");
    expect(dep).toMatchObject({
      kind: "deployment",
      status: "failure",
      parentKey: "cloudflare:pages:acc-1/blog",
      lastActivityAt: "2026-12-03T00:00:00Z",
      attributes: { environment: "production", url: "https://def.blog-3x.pages.dev", state: "failure", creator: "cloudflare", provider: "Cloudflare", commit_sha: "abc1234def", commit_ref: "main", deployment_id: "dep-bad" },
    });
    // The project keeps its attributes as they were.
    expect(rows.find((r) => r.externalKey === "cloudflare:pages:acc-1/blog")?.attributes).toMatchObject({ latest_deployment: { id: "dep-bad", status: "failure" } });
  });
});

describe("cloudflare incomplete reads (r3)", () => {
  it("reports the account list incomplete when its page 2 fails, keeping the accounts it read", async () => {
    validToken();
    routes["/accounts?page=1&per_page=50"] = ok([{ id: "acc-1", name: "Acme" }], { page: 1, per_page: 1, total_pages: 2 });
    routes["/accounts?page=2&per_page=50"] = fail(500);
    expect(await cloudflare.verify(TOKEN)).toEqual({ ok: true, accountIds: ["acc-1"], label: "Acme", accountsComplete: false, scopesUnverified: true });
  });

  it("treats a page with success but no result as incomplete, not as an empty last page", async () => {
    accountOnly();
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = ok(workers(0, 50), { per_page: 50, count: 50 });
    routes["/accounts/acc-1/workers/scripts?page=2&per_page=50"] = { body: { success: true } };
    const { rows, complete } = await cloudflare.inventory(TOKEN, ["acc-1"]);
    expect(complete).toBe(false);
    expect(rows.filter((r) => r.externalKey.startsWith("cloudflare:worker:"))).toHaveLength(50);
  });

  it("guard: a real empty array on page 2 still ends a complete read", async () => {
    accountOnly();
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = ok(workers(0, 50), { per_page: 50, count: 50 });
    routes["/accounts/acc-1/workers/scripts?page=2&per_page=50"] = ok([], { per_page: 50, count: 0 });
    const { rows, complete } = await cloudflare.inventory(TOKEN, ["acc-1"]);
    expect(complete).toBe(true);
    expect(rows.filter((r) => r.externalKey.startsWith("cloudflare:worker:"))).toHaveLength(50);
  });
});

describe("cloudflare repeated pages (r4)", () => {
  it("r4: an endpoint that ignores page and repeats a non-empty page is incomplete, with the items once", async () => {
    accountOnly();
    const page = ok(workers(0, 50), { per_page: 50, count: 50 });
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = page;
    routes["/accounts/acc-1/workers/scripts?page=2&per_page=50"] = page;
    const { rows, complete } = await cloudflare.inventory(TOKEN, ["acc-1"]);
    expect(complete).toBe(false);
    expect(rows.filter((r) => r.externalKey.startsWith("cloudflare:worker:"))).toHaveLength(50);
  });

  it("r4 guard: a real empty page 2 is still complete", async () => {
    accountOnly();
    routes["/accounts/acc-1/workers/scripts?page=1&per_page=50"] = ok(workers(0, 50), { per_page: 50, count: 50 });
    routes["/accounts/acc-1/workers/scripts?page=2&per_page=50"] = ok([], { per_page: 50, count: 0 });
    const { complete } = await cloudflare.inventory(TOKEN, ["acc-1"]);
    expect(complete).toBe(true);
  });
});
