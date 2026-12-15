/** B21: the fallback step inside the sweep: after grace only, and it never costs the normal alert. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/db";
import { deliverToPerson } from "./alerts/person";
import { pageGithub, pagerEnabled } from "./pager";
import { alertMuted } from "./mutes";
import { sweepQuietJobs } from "./checkins";
import { markIncident, startFallback } from "./fallback";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./pager", () => ({ pagerEnabled: vi.fn(), pageGithub: vi.fn() }));
vi.mock("./alerts/person", () => ({ deliverToPerson: vi.fn() }));
vi.mock("./fallback", () => ({ startFallback: vi.fn(), markIncident: vi.fn() }));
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


describe("fallback step in the sweep", () => {
  it("10: a slow job inside its grace dispatches nothing", async () => {
    // Due 5 minutes ago with a 10 minute grace: late, not yet down.
    rows = [{ ...job("slow"), nextDueAt: new Date(T0 - 5 * MIN), fallback: { repo: "o/n", workflow: "a.yml", ref: "main" } } as never];
    expect(await sweepQuietJobs(T0)).toEqual({ late: 1, down: 0 });
    expect(startFallback).not.toHaveBeenCalled();
    expect(deliverToPerson).not.toHaveBeenCalled();
  });
  it("4: past the grace the alert goes out first, then the fallback starts for that window and its line goes on the incident", async () => {
    const due = new Date(T0 - 4 * HOUR);
    rows = [{ ...job("dead"), fallback: { repo: "o/n", workflow: "a.yml", ref: "main" } } as never];
    vi.mocked(startFallback).mockResolvedValue("Fallback started: a.yml on o/n");
    await sweepQuietJobs(T0);
    expect(startFallback).toHaveBeenCalledWith(expect.objectContaining({ id: "dead" }), due.getTime(), T0);
    expect(vi.mocked(deliverToPerson).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(startFallback).mock.invocationCallOrder[0]);
    expect(markIncident).toHaveBeenCalledWith("user-1", "dead", due.getTime(), "Fallback started: a.yml on o/n");
    expect(JSON.stringify(vi.mocked(deliverToPerson).mock.calls)).not.toContain("Fallback started");
  });
  it("4: a fallback that never returns cannot stop the alert, which is already sent", async () => {
    rows = [{ ...job("dead"), fallback: { repo: "o/n", workflow: "a.yml", ref: "main" } } as never];
    vi.mocked(startFallback).mockReturnValue(new Promise(() => undefined));
    void sweepQuietJobs(T0);
    await vi.waitFor(() => expect(startFallback).toHaveBeenCalled());
    expect(deliverToPerson).toHaveBeenCalledTimes(1);
  });
  it("6: a throwing fallback step still sends the normal alert", async () => {
    rows = [{ ...job("dead"), fallback: { repo: "o/n", workflow: "a.yml", ref: "main" } } as never];
    vi.mocked(startFallback).mockRejectedValue(new Error("GitHub exploded"));
    expect(await sweepQuietJobs(T0)).toEqual({ late: 0, down: 1 });
    expect(deliverToPerson).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(deliverToPerson).mock.calls)).toContain("Job dead");
    expect(JSON.stringify(vi.mocked(deliverToPerson).mock.calls)).not.toContain("GitHub exploded");
  });
});
