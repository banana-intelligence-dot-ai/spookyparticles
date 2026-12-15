/** #103 Part 2: a job the probe pass deferred is not judged this sweep. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/db";
import { deliverToPerson } from "./alerts/person";
import { pageGithub, pagerEnabled } from "./pager";
import { alertMuted } from "./mutes";
import { sweepQuietJobs } from "./checkins";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./pager", () => ({ pagerEnabled: vi.fn(), pageGithub: vi.fn() }));
vi.mock("./alerts/person", () => ({ deliverToPerson: vi.fn() }));
vi.mock("./mutes", () => ({ alertMuted: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));
vi.mock("./claims", () => ({ claimsFor: vi.fn().mockResolvedValue([]), claimFor: vi.fn().mockReturnValue(null) }));
vi.mock("./agent-first", () => ({ shouldDeferToAgent: vi.fn().mockResolvedValue(false) }));

const dialect = new PgDialect();
const T0 = Date.parse("2026-12-08T19:05:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const job = (id: string) => ({
  id, userId: "user-1", name: `Job ${id}`, factory: null, metricName: null, token: `tok_${id}`, periodMinutes: 60, graceMinutes: 10, project: null, owner: null, alertMode: null, maxRunMinutes: null, minCount: null,
  valueMode: "total", valueCap: null, valueReset: null, dailyThreshold: null, milestone: null, source: "manual", externalRef: null, path: null, schedule: null, timeZone: null, probe: null, requestMethod: null,
  vercelConnectionId: null, vercelProjectId: null, vercelScopeId: null, vercelDeploymentId: null, lastEvidenceCheckedAt: null, evidenceState: null, status: "up", lastPingAt: new Date(T0 - 5 * HOUR),
  lastPingKind: "ok", lastNote: null, nextDueAt: new Date(T0 - 4 * HOUR), missCount: 0, createdAt: new Date(T0 - 30 * 24 * HOUR), updatedAt: new Date(T0 - 5 * HOUR), pausedUntil: null,
});

let rows: ReturnType<typeof job>[];
let alertInserts: number;
let updates: { set: Record<string, unknown>; params: unknown[] }[];
const db = {
  delete: () => ({ where: async () => undefined }),
  select: () => ({ from: (table: unknown) => ({ where: (_cond: SQL) => {
    if (table === schema.checkinCountBuckets) return { groupBy: async () => [] };
    if (table === schema.checkinJobs) return Object.assign(Promise.resolve(rows), { limit: async () => rows.slice(0, 1) });
    if (table === schema.alertChannels) return Promise.resolve([]);
    return Object.assign(Promise.resolve([]), { limit: async () => [{ email: "person@example.com" }], orderBy: () => ({ limit: async () => [] }) });
  } }) }),
  insert: () => ({ values: async () => undefined }),
  execute: async (query: SQL) => {
    if (!/insert into "alerts"/i.test(dialect.sqlToQuery(query).sql)) throw new Error("unexpected statement");
    alertInserts += 1;
    return { rows: [{ id: `alert-${alertInserts}`, found: true, alert_mode: null }] };
  },
  update: (_table: unknown) => ({ set: (set: Record<string, unknown>) => ({ where: (cond: SQL) => {
    updates.push({ set, params: dialect.sqlToQuery(cond).params });
    return Object.assign(Promise.resolve(rows), { returning: async () => rows });
  } }) }),
};

beforeEach(() => {
  rows = [];
  alertInserts = 0;
  updates = [];
  vi.clearAllMocks();
  vi.stubEnv("SP_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(alertMuted).mockResolvedValue(false);
  vi.mocked(pagerEnabled).mockReturnValue(false);
  vi.mocked(pageGithub).mockResolvedValue({ ok: true });
  vi.mocked(deliverToPerson).mockResolvedValue([{ kind: "email", label: "account email", ok: true }] as never);
});

describe("skipJobIds", () => {
  it("10 skipped overdue jobs get no status change and no alert; a non-skipped overdue job in the same call goes down", async () => {
    const skipped = Array.from({ length: 10 }, (_, i) => job(`skip-${i}`));
    const other = job("other");
    rows = [...skipped, other];
    const res = await sweepQuietJobs(T0, undefined, new Set(skipped.map((j) => j.id)));
    expect(res).toEqual({ late: 0, down: 1 });
    expect(alertInserts).toBe(1);
    expect(deliverToPerson).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(deliverToPerson).mock.calls)).toContain("Job other");
    expect(JSON.stringify(vi.mocked(deliverToPerson).mock.calls)).not.toContain("skip-");
    const skippedIds = new Set(skipped.map((j) => j.id));
    expect(updates.length).toBeGreaterThan(0);
    // No write at all targets a skipped id, and nothing was noticed for one.
    expect(updates.filter((u) => u.params.some((p) => skippedIds.has(String(p))))).toEqual([]);
    expect(updates.some((u) => u.params.includes("other") && u.set.status === "down")).toBe(true);
    expect(vi.mocked(deliverToPerson).mock.calls.filter((c) => JSON.stringify(c).includes("skip-"))).toEqual([]);
  });
  it("with no skip set the same 10 jobs all go down", async () => {
    rows = Array.from({ length: 10 }, (_, i) => job(`skip-${i}`));
    expect(await sweepQuietJobs(T0)).toEqual({ late: 0, down: 10 });
  });
});
