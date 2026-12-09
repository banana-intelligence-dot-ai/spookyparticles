import { beforeEach, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";

const mocks = vi.hoisted(() => ({
  keyScopes: ["read", "write"] as ("read" | "write")[],
  missing: vi.fn(),
}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/require-actor", async () => {
  const { createRequireActor } = await import("@/lib/actor");
  return {
    requireActor: createRequireActor({
      getSessionUserId: async () => null,
      findApiKeyByHash: async () => ({ id: "key-1", userId: "owner-1", scopes: mocks.keyScopes, revokedAt: null, expiresAt: null }),
      touchApiKey: async () => {},
    }),
  };
});
vi.mock("@/lib/checkin-usage", async (original) => ({ ...await original<typeof import("@/lib/checkin-usage")>(), missingRunUsage: mocks.missing }));

import { POST } from "./route";
import { GET } from "./missing/route";

const body = {
  pingId: "11111111-1111-4111-8111-111111111111",
  source: "claude",
  matchedBy: "run_id",
  model: "claude-opus-5-5",
  inputTokens: 100,
  outputTokens: 20,
  cacheReadTokens: 30,
  cacheWriteTokens: 10,
  sessionRef: "a".repeat(64),
};

type InsertQuery = { kind: "usage" | "audit"; value: Record<string, unknown> };
let ownerFound: boolean;
let duplicateFound: boolean;
let selectCount: number;
let auditFails: boolean;
let usageInsertFailsUnique: boolean;
let ownershipWhereParams: unknown[];
let prepared: InsertQuery[];
let usageRows: Record<string, unknown>[];
let auditRows: Record<string, unknown>[];
let transactionCalls: number;

function sqlParams(value: unknown): unknown[] {
  if (!value || typeof value !== "object") return [];
  const row = value as { queryChunks?: unknown[]; value?: unknown };
  if (Array.isArray(row.queryChunks)) return row.queryChunks.flatMap(sqlParams);
  return "value" in row && !Array.isArray(row.value) ? [row.value] : [];
}

const db = {
  select: () => {
    const ownership = selectCount++ % 2 === 0;
    const rows = () => ownership
      ? ownerFound ? [{ id: body.pingId }] : []
      : duplicateFound ? [{ id: "usage-1" }] : [];
    return { from: () => ownership
      ? { innerJoin: () => ({ where: (condition: unknown) => {
        ownershipWhereParams = sqlParams(condition);
        return { limit: async () => rows() };
      } }) }
      : { where: () => ({ limit: async () => rows() }) } };
  },
  transaction: async (run: (tx: { insert: (table: unknown) => unknown }) => Promise<unknown>) => {
    transactionCalls += 1;
    const staged: InsertQuery[] = [];
    const tx = { insert: (table: unknown) => ({ values: (value: Record<string, unknown>) => {
      if (table === schema.checkinPingUsage && usageInsertFailsUnique) throw Object.assign(new Error("duplicate key"), { code: "23505" });
      const query: InsertQuery = { kind: table === schema.checkinPingUsage ? "usage" : "audit", value };
      prepared.push(query);
      return { then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) => Promise.resolve().then(() => {
        if (auditFails && query.kind === "audit") throw new Error("audit insert failed");
        staged.push(query);
      }).then(resolve, reject) };
    } }) };
    await run(tx);
    usageRows.push(...staged.filter((query) => query.kind === "usage").map((query) => query.value));
    auditRows.push(...staged.filter((query) => query.kind === "audit").map((query) => query.value));
  },
};

const request = () => new Request("https://x.test/api/v1/checkins/usage", {
  method: "POST",
  headers: { authorization: "Bearer sp_test_key", "content-type": "application/json" },
  body: JSON.stringify(body),
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
  mocks.keyScopes = ["read", "write"];
  ownerFound = true;
  duplicateFound = false;
  selectCount = 0;
  auditFails = false;
  usageInsertFailsUnique = false;
  ownershipWhereParams = [];
  prepared = [];
  usageRows = [];
  auditRows = [];
  transactionCalls = 0;
});

it("lists only the signed-in account's missing usage with a read key", async () => {
  mocks.keyScopes = ["read"];
  const expected = { runs: [{ pingId: body.pingId, jobName: "Writer", runId: "run-1", startedAt: null, finishedAt: "2026-11-30T12:00:00.000Z", previousFinishedAt: "2026-11-30T11:00:00.000Z", periodMinutes: 60 }] };
  mocks.missing.mockResolvedValue(expected);
  const response = await GET(new Request("https://x.test/api/v1/checkins/usage/missing", { headers: { authorization: "Bearer sp_test_key" } }), undefined);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(expected);
  expect(mocks.missing).toHaveBeenCalledWith("owner-1");
});

it("appends owned usage and its audit row in one transaction", async () => {
  const created = await POST(request(), undefined);
  expect(created.status).toBe(201);
  const json = await created.json();
  expect(json).toMatchObject({ usage: { pingId: body.pingId, estimatedUsd: 0.000856 } });
  expect(usageRows).toEqual([expect.objectContaining({ id: json.usage.id, ...body, estimatedUsd: 0.000856 })]);
  expect(auditRows).toEqual([{
    actor: "api_key:key-1",
    userId: "owner-1",
    action: "checkin.usage_reported",
    target: `checkin_ping_usage:${json.usage.id}`,
    before: null,
    after: { pingId: body.pingId, source: body.source, matchedBy: body.matchedBy, model: body.model },
  }]);
  expect(prepared.map((query) => query.kind)).toEqual(["usage", "audit"]);
  expect(transactionCalls).toBe(1);
});

it("prices each model in a mixed-model session and ignores unknown model value", async () => {
  const mixed = {
    ...body,
    model: "claude-opus-5-5",
    inputTokens: 200_000,
    outputTokens: 400_000,
    cacheReadTokens: 200_000,
    cacheWriteTokens: 200_000,
    models: [
      { model: "claude-haiku-5-5", inputTokens: 100_000, outputTokens: 100_000, cacheReadTokens: 100_000, cacheWriteTokens: 100_000 },
      { model: "claude-opus-5-5", inputTokens: 0, outputTokens: 200_000, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { model: "unknown-model", inputTokens: 100_000, outputTokens: 100_000, cacheReadTokens: 100_000, cacheWriteTokens: 100_000 },
    ],
  };
  const response = await POST(new Request("https://x.test/api/v1/checkins/usage", {
    method: "POST",
    headers: { authorization: "Bearer sp_test_key", "content-type": "application/json" },
    body: JSON.stringify(mixed),
  }), undefined);

  expect(response.status).toBe(201);
  expect((await response.json()).usage.estimatedUsd).toBe(4.3675);
  expect(usageRows).toEqual([expect.objectContaining({ model: "claude-opus-5-5", estimatedUsd: 4.3675 })]);
  expect(usageRows[0]).not.toHaveProperty("models");
});

it("rolls back the usage row when its audit insert fails", async () => {
  auditFails = true;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const response = await POST(request(), undefined);
  log.mockRestore();
  expect(response.status).toBe(500);
  expect(prepared.map((query) => query.kind)).toEqual(["usage", "audit"]);
  expect(usageRows).toHaveLength(0);
  expect(auditRows).toHaveLength(0);
});

it("returns 403 for a read-only API key without preparing a usage row", async () => {
  mocks.keyScopes = ["read"];
  const response = await POST(request(), undefined);
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: { code: "insufficient_scope", message: 'This key lacks the "write" scope' } });
  expect(prepared).toHaveLength(0);
});

it("returns 409 without inserting when the ping and source already exist", async () => {
  duplicateFound = true;
  const response = await POST(request(), undefined);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: { code: "usage_exists", message: "Usage was already reported for this ping and source" } });
  expect(prepared).toHaveLength(0);
});

it("returns 409 and writes no audit when the usage insert loses a uniqueness race", async () => {
  usageInsertFailsUnique = true;
  const response = await POST(request(), undefined);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: { code: "usage_exists", message: "Usage was already reported for this ping and source" } });
  expect(prepared).toHaveLength(0);
  expect(usageRows).toHaveLength(0);
  expect(auditRows).toHaveLength(0);
});

it("returns 404 without inserting when the ping belongs to another account", async () => {
  ownerFound = false;
  const response = await POST(request(), undefined);
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: { code: "ping_not_found", message: "Ping not found" } });
  expect(ownershipWhereParams).toEqual(expect.arrayContaining([body.pingId, "owner-1"]));
  expect(prepared).toHaveLength(0);
});
