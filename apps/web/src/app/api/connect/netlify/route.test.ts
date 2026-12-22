import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "nfp_SENTINEL_never_store_or_print_0123456789";
const EMAIL = "x@sentinel.test";
const mocks = vi.hoisted(() => ({
  userId: "user-1",
  available: true,
  saves: [] as Record<string, unknown>[],
  audits: [] as unknown[],
  updates: [] as Record<string, unknown>[],
  syncRows: [] as unknown[],
  saveConnection: vi.fn(async (input: Record<string, unknown>) => {
    mocks.saves.push(input);
    return {
      id: "conn-netlify",
      userId: "user-1",
      provider: "netlify",
      externalAccountId: "user-netlify",
      display: "Ada",
      scopes: ["sites:read", "deploys:read"],
      status: "active",
      statusReason: null,
      encryptedAccessToken: "sealed-ciphertext",
      encryptedRefreshToken: null,
      tokenExpiresAt: null,
      keyId: "primary",
      createdAt: new Date("2026-12-20T00:00:00Z"),
      lastSyncedAt: null,
      revokedAt: null,
    };
  }),
  startSync: vi.fn(async () => {
    const row = { syncRunId: "run-1", workflowRunId: "wf-1" };
    mocks.syncRows.push(row);
    return row;
  }),
  track: vi.fn(async () => {}),
  verify: vi.fn(async () => ({ ok: true as const, accountIds: ["team-1"], label: "Acme" })),
}));

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/connect", () => ({ sessionUserId: async () => mocks.userId }));
vi.mock("@/lib/analytics/server", () => ({ track: mocks.track }));
vi.mock("@/lib/audit", () => ({ appendAudit: async (event: unknown) => { mocks.audits.push(event); } }));
vi.mock("@/lib/sync", () => ({ startSync: mocks.startSync, resyncHostsQuietlyFor: async () => {} }));
vi.mock("@/lib/hosts/netlify", () => ({
  NetlifyApiError: class NetlifyApiError extends Error { constructor(readonly status: number) { super(`Netlify answered ${status}`); } },
  netlify: { verify: mocks.verify },
}));
vi.mock("@/lib/agent-listening", () => ({ recordInboxRead: async () => {} }));
vi.mock("@/lib/catches", () => ({ catchesFor: async () => ({ catches: [] }), recordDeploys: async () => {} }));
vi.mock("@/lib/incidents", () => ({ incidentsFor: async () => ({ incidents: [] }), watchedJobs: async () => [] }));
vi.mock("@/lib/projects", async (original) => {
  const real = await original<typeof import("@/lib/projects")>();
  return { ...real,
    projectsFor: async () => ({
      projects: [{ id: "project-netlify", name: "owner/app", kind: "repo", host: "Netlify", url: null, deployments: [{ environment: "production", provider: "Netlify", state: "success", url: "https://app.netlify.app", at: "2026-12-20T03:02:00Z" }] }],
      unlinked: [], totals: { projects: 1 },
    }),
    projectPageFor: async () => ({ project: { name: "owner/app" }, deployments: [{ environment: "production", provider: "Netlify", state: "success", url: "https://app.netlify.app", at: "2026-12-20T03:02:00Z" }], domains: [] }),
  };
});
vi.mock("@/lib/push-check", async (original) => ({ ...await original<typeof import("@/lib/push-check")>(), pushCheckFor: async () => ({ live: true, deployments: [{ provider: "Netlify", state: "success", sha: "abcdef0" }] }) }));
vi.mock("@/lib/commit-outcome", async (original) => ({ ...await original<typeof import("@/lib/commit-outcome")>(), commitOutcomeFor: async () => ({ sha: "abcdef0", deployed: true, broke: [], fixed: null, minutesToFix: null, provider: "Netlify" }) }));
vi.mock("@/db", async (original) => {
  const real = await original<typeof import("@/db")>();
  return {
    ...real,
    getDb: () => ({
      update: () => ({ set: (value: Record<string, unknown>) => ({ where: async () => { mocks.updates.push(value); } }) }),
    }),
  };
});
vi.mock("@/lib/connections", async (original) => {
  const real = await original<typeof import("@/lib/connections")>();
  return {
    ...real,
    connectionProviderAvailable: async (provider: string) => provider === "netlify" && mocks.available,
    saveConnection: mocks.saveConnection,
  };
});

import { revokeConnection } from "@/lib/connections";
import { POST } from "./route";
import { NETLIFY_DISCONNECT_COPY } from "@/app/app/settings/netlify-connect";
import type { Actor } from "@/lib/actor";
import { buildMcpToolSurface } from "@/lib/mcp/consolidation";
import { handleMessage } from "@/lib/mcp/protocol";
import { toolsFor } from "@/lib/mcp/tools";
import { NetlifyApiError } from "@/lib/hosts/netlify";

const actor: Actor = { userId: "user-1", via: "api_key", scopes: ["read"], label: "test" };
const rpc = (tool: string, args: Record<string, unknown>, id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: args } });

const post = (body: unknown) => POST(new Request("https://spookyparticles.com/api/connect/netlify", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
}), undefined as never);

let userSequence = 0;

beforeEach(() => {
  mocks.userId = `user-${++userSequence}`;
  mocks.available = true;
  mocks.saves.length = 0;
  mocks.audits.length = 0;
  mocks.updates.length = 0;
  mocks.syncRows.length = 0;
  mocks.saveConnection.mockClear();
  mocks.startSync.mockClear();
  mocks.track.mockClear();
  mocks.verify.mockReset().mockResolvedValue({ ok: true, accountIds: ["team-1"], label: "Acme" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/connect/netlify", () => {
  it("Netlify connect encrypts the token through saveConnection and returns only the public connection shape", async () => {
    for (const body of [{}, { token: 42 }, { token: "   " }]) {
      const bad = await post(body);
      expect(bad.status).toBe(400);
    }
    expect(mocks.saveConnection).not.toHaveBeenCalled();

    mocks.available = false;
    const hidden = await post({ token: TOKEN });
    expect(hidden.status).toBe(404);
    expect(mocks.saveConnection).not.toHaveBeenCalled();

    mocks.available = true;
    const response = await post({ token: `  ${TOKEN}  ` });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(mocks.saveConnection).toHaveBeenCalledWith(expect.objectContaining({
      userId: mocks.userId,
      provider: "netlify",
      externalAccountId: "team-1",
      accessToken: TOKEN,
    }));
    expect(JSON.parse(text)).toMatchObject({ connection: { id: "conn-netlify", provider: "netlify", display: "Ada", status: "active" } });
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("encryptedAccessToken");
    expect(mocks.startSync).toHaveBeenCalledTimes(1);
  });

  it("refuses Netlify tokens outside 20 to 200 characters before any provider request", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const token of ["x".repeat(19), "x".repeat(201), `  ${"x".repeat(19)}  `]) {
      const response = await post({ token });
      expect(response.status).toBe(400);
    }
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.saveConnection).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("allows five attempts per user, refuses the sixth before Netlify, and leaves another user unaffected", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await post({ token: TOKEN })).status).toBe(200);
    }
    expect(mocks.verify).toHaveBeenCalledTimes(5);

    const limited = await post({ token: TOKEN });
    const text = await limited.text();
    expect(limited.status).toBe(429);
    expect(JSON.parse(text)).toEqual({
      error: {
        code: "rate_limited",
        message: "Too many Netlify connection attempts. Try again in 10 minutes.",
      },
    });
    expect(text).not.toContain(TOKEN);
    expect(mocks.verify).toHaveBeenCalledTimes(5);
    expect(fetchSpy).not.toHaveBeenCalled();

    mocks.userId = "another-user";
    expect((await post({ token: TOKEN })).status).toBe(200);
    expect(mocks.verify).toHaveBeenCalledTimes(6);
  });

  it("the Netlify token and personal fields never appear in failure paths logs audits responses or real MCP output", async () => {
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => logged.push(args.map(String).join(" ")));
    }
    const response = await post({ token: TOKEN });
    const responseBody = await response.text();
    const surface = buildMcpToolSurface(toolsFor(actor));
    const mcpOutput = await handleMessage([
      rpc("projects", { action: "list" }, 1),
      rpc("projects", { action: "status", project: "owner/app" }, 2),
      rpc("releases", { action: "push_status", repo: "owner/app", sha: "abcdef0" }, 3),
      rpc("releases", { action: "commit_outcome", repo: "owner/app", sha: "abcdef0" }, 4),
    ], surface);
    const failureBodies: string[] = [];
    for (const status of [0, 500, 200]) {
      mocks.verify.mockRejectedValueOnce(new NetlifyApiError(status));
      const failed = await post({ token: TOKEN });
      failureBodies.push(await failed.text());
    }
    const publicSurfaces = {
      responseBody,
      failureBodies,
      audits: mocks.audits,
      syncRows: mocks.syncRows,
      logs: logged,
      errors: [],
      mcpOutput,
    };
    expect(JSON.stringify(publicSurfaces)).not.toContain(TOKEN);
    expect(JSON.stringify(publicSurfaces)).not.toContain(EMAIL);
    expect(mcpOutput).toMatchObject([
      { result: { structuredContent: { projects: [{ name: "owner/app", host: "Netlify", lastDeployState: "success" }] } } },
      { result: { structuredContent: { project: "owner/app", deployments: [{ provider: "Netlify", state: "success" }] } } },
      { result: { structuredContent: { live: true, deployments: [{ provider: "Netlify", state: "success" }] } } },
      { result: { structuredContent: { sha: "abcdef0", deployed: true, provider: "Netlify" } } },
    ]);
    expect(JSON.stringify(mocks.saves.map(({ accessToken: _token, ...safe }) => safe))).not.toContain(TOKEN);
  });

  it("disconnecting Netlify wipes both token columns makes no Netlify request and tells the user to delete the PAT in Netlify", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const connection = {
      id: "conn-netlify",
      userId: "user-1",
      provider: "netlify",
      externalAccountId: "user-netlify",
      display: "Ada",
      scopes: [],
      status: "active",
      statusReason: null,
      encryptedAccessToken: "sealed-ciphertext",
      encryptedRefreshToken: "sealed-refresh",
      tokenExpiresAt: null,
      keyId: "primary",
      createdAt: new Date(),
      lastSyncedAt: null,
      revokedAt: null,
    };
    const result = await revokeConnection(connection as never, "user:user-1");
    expect(result).toMatchObject({ provider: "netlify", providerRevoked: false });
    expect(mocks.updates).toContainEqual(expect.objectContaining({
      status: "revoked",
      encryptedAccessToken: null,
      encryptedRefreshToken: null,
      tokenExpiresAt: null,
    }));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(NETLIFY_DISCONNECT_COPY).toMatch(/delete (the|this|your) (personal access )?token in Netlify/i);
  });
});
