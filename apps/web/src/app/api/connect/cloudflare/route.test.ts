/**
 * #92 Part 2: POST /api/connect/cloudflare. Mocked Cloudflare fixtures and a fake
 * database; the real encrypt() seals the token. Nothing reaches Cloudflare.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  inserted: [] as Record<string, unknown>[],
  audits: [] as unknown[],
  startSync: vi.fn(async () => ({ syncRunId: "run-1", workflowRunId: "wf-1" })),
}));

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/connect", () => ({ sessionUserId: async () => "user-1" }));
vi.mock("@/lib/analytics/server", () => ({ track: async () => {} }));
vi.mock("@/lib/audit", () => ({ appendAudit: async (e: unknown) => { mocks.audits.push(e); } }));
vi.mock("@/lib/sync", () => ({ startSync: mocks.startSync }));
vi.mock("@/db", async (original) => {
  const real = await original<typeof import("@/db")>();
  return {
    ...real,
    getDb: () => ({
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          mocks.inserted.push(v);
          return { onConflictDoUpdate: () => ({ returning: async () => [{ id: "conn-1", createdAt: new Date(), lastSyncedAt: null, revokedAt: null, tokenExpiresAt: null, ...v }] }) };
        },
      }),
    }),
  };
});

import { POST } from "./route";

const TOKEN = "cfTok_SECRETfixture_0123456789abcdefghij";
const BASE = "https://api.cloudflare.com/client/v4";
let routes: Record<string, { status?: number; body: unknown }>;
let logged: string[];

beforeEach(() => {
  process.env.SP_MASTER_KEY = randomBytes(32).toString("base64");
  mocks.inserted.length = 0;
  mocks.audits.length = 0;
  mocks.startSync.mockClear();
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(" ")); });
  }
  routes = {
    "/user/tokens/verify": { body: { success: true, result: { id: "tok-1", status: "active" } } },
    "/user/tokens/tok-1": { status: 403, body: { success: false, result: null } },
    "/accounts?page=1&per_page=50": { body: { success: true, result: [{ id: "acc-1", name: "Acme" }], result_info: { page: 1, total_pages: 1 } } },
  };
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const path = String(input).slice(BASE.length);
    const hit = routes[path];
    return new Response(JSON.stringify(hit?.body ?? { success: false }), { status: hit ? (hit.status ?? 200) : 404 });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const post = (body: unknown) => POST(new Request("https://spookyparticles.com/api/connect/cloudflare", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), undefined as never);

describe("POST /api/connect/cloudflare", () => {
  it("stores the token encrypted, starts the first sync, and never returns or logs it", async () => {
    const res = await post({ token: TOKEN });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text)).toMatchObject({ connection: { id: "conn-1", provider: "cloudflare", display: "Acme", status: "active" } });

    expect(mocks.inserted).toHaveLength(1);
    const row = mocks.inserted[0];
    expect(row.provider).toBe("cloudflare");
    expect(typeof row.encryptedAccessToken).toBe("string");
    expect(row.encryptedAccessToken).not.toBe(TOKEN);
    expect(String(row.encryptedAccessToken)).not.toContain(TOKEN.slice(6, 26));
    // The default fixture's token cannot read its own policies, so no scopes are claimed.
    expect(row.scopes).toEqual(["unverified (token cannot read its own policies)"]);
    expect(JSON.stringify(mocks.audits)).toContain("unverified (token cannot read its own policies)");
    expect(JSON.stringify(mocks.audits)).not.toContain("workers:read");
    expect(mocks.startSync).toHaveBeenCalledTimes(1);

    const part = TOKEN.slice(6, 26);
    expect(text).not.toContain(part);
    expect(logged.join("\n")).not.toContain(part);
    expect(JSON.stringify(mocks.audits)).not.toContain(part);
    expect(res.headers.get("location") ?? "").not.toContain(part);
  });

  it("records the read scopes when the token's own policies are readable and all Read", async () => {
    routes["/user/tokens/tok-1"] = { body: { success: true, result: { id: "tok-1", policies: [{ permission_groups: [{ name: "Workers Scripts Read" }] }] } } };
    const res = await post({ token: TOKEN });
    expect(res.status).toBe(200);
    expect((mocks.inserted[0].scopes as string[]).every((s) => s.endsWith(":read"))).toBe(true);
  });

  it("refuses a token with an edit permission and stores nothing", async () => {
    routes["/user/tokens/tok-1"] = { body: { success: true, result: { id: "tok-1", policies: [{ permission_groups: [{ name: "Zone Edit" }] }] } } };
    const res = await post({ token: TOKEN });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text).error.code).toBe("token_can_edit");
    expect(text).not.toContain(TOKEN.slice(6, 26));
    expect(mocks.inserted).toHaveLength(0);
    expect(mocks.startSync).not.toHaveBeenCalled();
  });

  it("says Cloudflare did not accept a token it answers 401 for", async () => {
    routes["/user/tokens/verify"] = { status: 401, body: { success: false, result: null } };
    const res = await post({ token: TOKEN });
    expect(res.status).toBe(400);
    expect(JSON.parse(await res.text()).error.code).toBe("token_rejected");
    expect(mocks.inserted).toHaveLength(0);
  });
});
