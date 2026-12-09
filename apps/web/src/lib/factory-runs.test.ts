import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: mocks.getDb }));

import { schema } from "@/db";
import { ApiError } from "@/lib/http";
import * as factoryPanel from "./factory-panel";

type RunRow = {
  id: string;
  userId: string;
  factory: string | null;
  name: string;
  station: string;
  jobId: string;
  kind: "ok" | "fail" | "start";
  note: string | null;
  at: Date;
  model: string | null;
  env: "prod" | "dev" | null;
  inputTokens: number | null;
  outputTokens: number | null;
  runId: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  estimatedUsd: number | null;
  usageModel?: string | null;
  usageInputTokens?: number | null;
  usageOutputTokens?: number | null;
  usageEstimatedUsd?: number | null;
};

type FactoryRunsFor = (userId: string, input?: { days?: unknown; factory?: unknown }) => Promise<{
  since: string;
  until: string;
  days: number;
  runs: Record<string, unknown>[];
  truncated: boolean;
}>;

const factoryRunsFor = (factoryPanel as unknown as { factoryRunsFor: FactoryRunsFor }).factoryRunsFor;
const now = new Date("2026-12-01T12:00:00.000Z");
const at = (minute: number) => new Date(now.getTime() - minute * 60_000);

function paramsOf(value: unknown): unknown[] {
  if (!value || typeof value !== "object") return [];
  const item = value as { queryChunks?: unknown[]; value?: unknown };
  if (Array.isArray(item.queryChunks)) return item.queryChunks.flatMap(paramsOf);
  return "value" in item && !Array.isArray(item.value) ? [item.value] : [];
}

function fakeDb(source: RunRow[]) {
  const state = { params: [] as unknown[], limits: [] as number[], lateralJoins: 0, tables: [] as unknown[], writes: 0 };
  const select = vi.fn((fields?: Record<string, unknown>) => {
    let limit: number | null = null;
    let ordered = false;
    const localParams: unknown[] = [];
    const query: Record<string, unknown> = {};
    for (const method of ["innerJoin", "leftJoin", "groupBy"] as const) query[method] = () => query;
    query.leftJoinLateral = () => { state.lateralJoins++; return query; };
    query.innerJoinLateral = () => { state.lateralJoins++; return query; };
    query.from = (table: unknown) => { state.tables.push(table); return query; };
    query.where = (condition: unknown) => {
      const values = paramsOf(condition);
      localParams.push(...values);
      state.params.push(...values);
      return query;
    };
    query.orderBy = () => { ordered = true; return query; };
    query.limit = (value: number) => { limit = value; state.limits.push(value); return query; };
    query.as = () => new Proxy({}, { get: (_target, key) => fields?.[String(key)] });
    query.then = (resolve: (rows: RunRow[]) => unknown, reject: (error: unknown) => unknown) => {
      try {
        let rows = [...source];
        const user = localParams.find((value) => value === "owner-1" || value === "other-1");
        if (user) rows = rows.filter((row) => row.userId === user);
        const factory = localParams.find((value) => value === "News" || value === "Video");
        if (factory) rows = rows.filter((row) => row.factory === factory);
        if (localParams.includes("start")) rows = rows.filter((row) => row.kind !== "start");
        const since = localParams.find((value): value is Date => value instanceof Date);
        if (since) rows = rows.filter((row) => (row.finishedAt ?? row.at).getTime() >= since.getTime());
        if (ordered) rows.sort((a, b) => (b.finishedAt ?? b.at).getTime() - (a.finishedAt ?? a.at).getTime());
        if (limit !== null) rows = rows.slice(0, limit);
        return Promise.resolve(rows).then(resolve, reject);
      } catch (error) {
        return Promise.reject(error).then(resolve, reject);
      }
    };
    return query;
  });
  const write = () => { state.writes++; throw new Error("factory runs must be read only"); };
  return { db: { select, insert: write, update: write, delete: write }, state };
}

function row(extra: Partial<RunRow> = {}): RunRow {
  return {
    id: "job-1", userId: "owner-1", factory: "News", name: "Writer", station: "Writer", jobId: "job-1",
    kind: "ok", note: "private note with https://secret.example/ping/token", at: at(5), model: "gpt-6", env: "prod",
    inputTokens: 14, outputTokens: 3, runId: "run-1", startedAt: at(10), finishedAt: at(5), estimatedUsd: 0.012,
    ...extra,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.clearAllMocks();
});

afterEach(() => vi.useRealTimers());

describe("factoryRunsFor", () => {
  it("maps completed runs, prefers ping usage, falls back to session usage, and omits private fields", async () => {
    const own = row({ kind: "fail", runId: "own", usageModel: "ignored", usageInputTokens: 999, usageOutputTokens: 999, usageEstimatedUsd: 9.99 });
    const recovered = row({ runId: "recovered", at: at(30), finishedAt: at(20), startedAt: at(22), model: null, env: null, inputTokens: null, outputTokens: null, estimatedUsd: null, usageModel: "claude-opus-5-5", usageInputTokens: 120, usageOutputTokens: 30, usageEstimatedUsd: 0.04 });
    const empty = row({ runId: "empty", at: at(40), finishedAt: null, startedAt: null, model: null, inputTokens: null, outputTokens: null, estimatedUsd: null });
    const started = row({ kind: "start", runId: "start", at: at(1), finishedAt: at(1) });
    const { db, state } = fakeDb([empty, started, recovered, own]);
    mocks.getDb.mockReturnValue(db);

    const result = await factoryRunsFor("owner-1");

    expect(result).toMatchObject({ since: "2026-11-24T12:00:00.000Z", until: now.toISOString(), days: 7, truncated: false });
    expect(result.runs).toEqual([
      { factory: "News", station: "Writer", jobId: "job-1", runId: "own", result: "fail", model: "gpt-6", env: "prod", envLabel: "prod", inputTokens: 14, outputTokens: 3, totalTokens: 17, tokenValueUsd: 0.012, usageSource: "ping", startedAt: at(10).toISOString(), finishedAt: at(5).toISOString(), durationMs: 300_000 },
      { factory: "News", station: "Writer", jobId: "job-1", runId: "recovered", result: "pass", model: "claude-opus-5-5", env: "mixed", envLabel: "dev + prod mixed", inputTokens: 120, outputTokens: 30, totalTokens: 150, tokenValueUsd: 0.04, usageSource: "session_logs", startedAt: at(22).toISOString(), finishedAt: at(20).toISOString(), durationMs: 120_000 },
      { factory: "News", station: "Writer", jobId: "job-1", runId: "empty", result: "pass", model: null, env: "prod", envLabel: "prod", inputTokens: null, outputTokens: null, totalTokens: null, tokenValueUsd: null, usageSource: null, startedAt: null, finishedAt: at(40).toISOString(), durationMs: null },
    ]);
    for (const run of result.runs) {
      expect(run).not.toHaveProperty("note");
      expect(run).not.toHaveProperty("metricName");
      expect(run).not.toHaveProperty("metricValue");
      expect(run).not.toHaveProperty("pingUrl");
      expect(run).not.toHaveProperty("token");
    }
    expect(JSON.stringify(result)).not.toContain("secret.example");
    expect(state.writes).toBe(0);
  });

  it("trims the factory filter and scopes the query to the signed in user", async () => {
    const ownNews = row({ runId: "own-news" });
    const ownVideo = row({ id: "job-2", jobId: "job-2", factory: "Video", runId: "own-video" });
    const otherNews = row({ id: "job-3", jobId: "job-3", userId: "other-1", runId: "other-news" });
    const { db, state } = fakeDb([otherNews, ownVideo, ownNews]);
    mocks.getDb.mockReturnValue(db);

    const result = await factoryRunsFor("owner-1", { days: 3, factory: " News " });

    expect(result.days).toBe(3);
    expect(result.runs.map((run) => run.runId)).toEqual(["own-news"]);
    expect(state.params).toEqual(expect.arrayContaining(["owner-1", "News", "start", new Date("2026-11-28T12:00:00.000Z")]));
    expect(state.lateralJoins).toBeGreaterThan(0);
    expect(state.tables).toContain(schema.checkinPingUsage);
  });

  it("returns the newest 2000 runs and reports truncation", async () => {
    const rows = Array.from({ length: 2001 }, (_, index) => row({ runId: `run-${index}`, at: new Date(now.getTime() - index), finishedAt: new Date(now.getTime() - index) }));
    const { db, state } = fakeDb(rows);
    mocks.getDb.mockReturnValue(db);

    const result = await factoryRunsFor("owner-1");

    expect(result.runs).toHaveLength(2000);
    expect(result.truncated).toBe(true);
    expect(result.runs[0].runId).toBe("run-0");
    expect(result.runs[1999].runId).toBe("run-1999");
    expect(state.limits).toContain(2001);
  });

  it.each([0, 8, 1.5, "not-a-number"])("rejects invalid days %j with 400", async (days) => {
    const { db } = fakeDb([]);
    mocks.getDb.mockReturnValue(db);
    await expect(factoryRunsFor("owner-1", { days })).rejects.toMatchObject({ status: 400 } satisfies Partial<ApiError>);
  });

  it.each(["", " ", "x".repeat(61), 42])("rejects invalid factory %j with 400", async (factory) => {
    const { db } = fakeDb([]);
    mocks.getDb.mockReturnValue(db);
    await expect(factoryRunsFor("owner-1", { factory })).rejects.toMatchObject({ status: 400 } satisfies Partial<ApiError>);
  });
});
