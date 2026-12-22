import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

const state = vi.hoisted(() => ({
  connections: [] as Record<string, unknown>[],
  nodes: [] as { id: string; userId: string; kind: string; attributes: Record<string, unknown> }[],
}));

vi.mock("@/db", async (original) => {
  const real = await original<typeof import("@/db")>();
  const chain = (rows: Record<string, unknown>[]) => {
    const value = Promise.resolve(rows) as Promise<Record<string, unknown>[]> & {
      where: () => ReturnType<typeof chain>;
      limit: (count: number) => Promise<Record<string, unknown>[]>;
    };
    value.where = () => chain(rows);
    value.limit = (count) => Promise.resolve(rows.slice(0, count));
    return value;
  };
  return {
    ...real,
    getDb: () => ({
      select: () => ({ from: (table: unknown) => chain(
        table === real.schema.connections ? state.connections
          : table === real.schema.nodes ? state.nodes
            : [],
      ) }),
      update: () => ({ set: (value: { attributes?: never }) => ({ where: async () => {
        if (!value.attributes) return;
        const params = new PgDialect().sqlToQuery(value.attributes).params;
        for (const param of params) {
          if (typeof param !== "string") continue;
          const parsed = JSON.parse(param) as Record<string, unknown>;
          if (parsed.vercel_cron_offer) state.nodes[0].attributes = { ...state.nodes[0].attributes, ...parsed };
        }
      } }) }),
    }),
  };
});

import { advanceRefusalProgress, refusalPersistence, type RefusalProgress } from "@/lib/vercel-refusals";
import { encrypt } from "@/lib/crypto";
import { storedCronOffer } from "@/lib/vercel-crons-offer";
import { listScopeProjects, saveVercelCronOffer } from "./vercel";

describe("syncVercelProjects refusal state", () => {
  it("lets account success win over a later project refusal", () => {
    let progress: RefusalProgress = { refused: false, read: false, skip: false };
    const readProjects: string[] = [];
    const read = (project: string, outcome: { refused: boolean; read: boolean }) => {
      if (progress.skip) return;
      readProjects.push(project);
      progress = advanceRefusalProgress(progress, outcome);
    };

    read("project A", { refused: false, read: true });
    read("project B", { refused: true, read: false });
    read("project C", { refused: false, read: true });

    expect(readProjects).toEqual(["project A", "project B", "project C"]);
    expect(progress).toEqual({ refused: true, read: true, skip: false });
    expect(refusalPersistence(progress)).toBe("clear");
  });
});

describe("stored Vercel cron offer from the inventory step", () => {
  const scope = { kind: "team" as const, id: "team_1", slug: "team", name: "Team" };
  const calls: URL[] = [];
  let projectPages: Array<{ status?: number; body: unknown }>;

  beforeEach(() => {
    vi.stubEnv("SP_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
    const token = encrypt("opaque-vercel-token");
    const install = JSON.stringify({ via: "integration", installationId: "install_1", configurationId: "config_1", teamId: "team_1" });
    state.connections = [{
      id: "conn-1", userId: "user-1", provider: "vercel", externalAccountId: "integration:config_1", display: "Team",
      scopes: [`vercel-install:${install}`], status: "active", encryptedAccessToken: token.ciphertext, encryptedRefreshToken: null,
      tokenExpiresAt: null, keyId: token.keyId, statusReason: null, createdAt: new Date(), lastSyncedAt: null, revokedAt: null,
    }];
    state.nodes = [{
      id: "account-1", userId: "user-1", kind: "provider_account",
      attributes: { provider: "vercel", connection_id: "conn-1", schedules_refused_at: new Date().toISOString() },
    }];
    calls.length = 0;
    projectPages = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      calls.push(url);
      if (url.pathname === "/v10/projects") {
        const page = projectPages.shift();
        return new Response(JSON.stringify(page?.body ?? {}), { status: page?.status ?? 200 });
      }
      if (url.pathname === "/v5/domains") return new Response(JSON.stringify({ domains: [], pagination: { next: null } }));
      throw new Error(`unexpected fetch ${url.origin}${url.pathname}`);
    }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("uses project-setting crons without calling Schedules when the account has a recent refusal", async () => {
    projectPages = [{ body: { projects: [{
      id: "project-1", name: "site", accountId: "team_1",
      crons: { definitions: [{ path: "/api/daily", schedule: "0 1 * * *" }] },
    }], pagination: { next: null } } }];

    const listed = await listScopeProjects("conn-1", "account-1", scope);
    await saveVercelCronOffer("conn-1", "account-1", listed.projects, !listed.truncated);
    const stored = await storedCronOffer("user-1");

    expect(calls.some((url) => url.origin === "https://vercel-schedules.com")).toBe(false);
    expect(stored.crons.map((cron) => cron.path)).toEqual(["/api/daily"]);
    expect(stored.schedulesRefused).toBe(true);
  });

  it("stores no crons when a later project page fails", async () => {
    projectPages = [
      { body: { projects: [{
        id: "project-1", name: "site", accountId: "team_1",
        crons: { definitions: [{ path: "/api/daily", schedule: "0 1 * * *" }] },
      }], pagination: { next: 123 } } },
      { status: 500, body: { error: "failed" } },
    ];

    const listed = await listScopeProjects("conn-1", "account-1", scope);
    await saveVercelCronOffer("conn-1", "account-1", listed.projects, !listed.truncated);

    expect(listed.projectsPageFailed).toBe(true);
    expect((await storedCronOffer("user-1")).crons).toEqual([]);
  });
});
