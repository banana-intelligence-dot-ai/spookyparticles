/** #66 Part 2: quiet while paused, and the clock starts at the resume time. The pause is read against the clock only. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/db";
import { deliverToPerson } from "./alerts/person";
import { pageGithub, pagerEnabled } from "./pager";
import { alertMuted } from "./mutes";
import { recordPing, sweepQuietJobs } from "./checkins";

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
const T0 = Date.parse("2026-12-01T00:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;

/** Up, hourly, grace 10, last heard 5 h ago: overdue on its old clock by 4 h. */
const job = (pausedUntil: Date | null) => ({
  id: "job-1", userId: "user-1", name: "Weekly usage", factory: null, metricName: null, token: "tok_1", periodMinutes: 60, graceMinutes: 10, project: null, owner: null, alertMode: null, maxRunMinutes: null, minCount: null,
  valueMode: "total", valueCap: null, valueReset: null, dailyThreshold: null, milestone: null, source: "manual", externalRef: null, path: null, schedule: null, timeZone: null, probe: null, requestMethod: null,
  vercelConnectionId: null, vercelProjectId: null, vercelScopeId: null, vercelDeploymentId: null, lastEvidenceCheckedAt: null, evidenceState: null, status: "up", lastPingAt: new Date(T0 - 5 * HOUR),
  lastPingKind: "ok", lastNote: null, nextDueAt: new Date(T0 - 4 * HOUR), missCount: 0, createdAt: new Date(T0 - 30 * 24 * HOUR), updatedAt: new Date(T0 - 5 * HOUR), pausedUntil,
});

let rows: ReturnType<typeof job>[];
let jobUpdates: Record<string, unknown>[];
let pingRows: unknown[];
let alertInserts: number;

/** Applies the sweep's paused_until clause the way Postgres would, so a missing clause shows up as a candidate. */
function sweepFilter(q: { sql: string; params: unknown[] }, nowMs: number) {
  if (!/"paused_until" is null or "checkin_jobs"\."paused_until" <= \$\d+/.test(q.sql) && !/"paused_until" is null or "paused_until" <= \$\d+/.test(q.sql)) return rows;
  return rows.filter((r) => !r.pausedUntil || r.pausedUntil.getTime() <= nowMs);
}

let sweepNow = T0;
const db = {
  delete: () => ({ where: async () => undefined }),
  select: () => ({ from: (table: unknown) => ({ where: (cond: SQL) => {
    if (table === schema.checkinCountBuckets) return { groupBy: async () => [] };
    if (table === schema.checkinJobs) {
      const q = dialect.sqlToQuery(cond);
      return Object.assign(Promise.resolve(sweepFilter(q, sweepNow)), { limit: async () => rows.slice(0, 1) });
    }
    if (table === schema.alertChannels) return Promise.resolve([]);
    return Object.assign(Promise.resolve([]), { limit: async () => [{ email: "person@example.com" }], orderBy: () => ({ limit: async () => [] }) });
  } }) }),
  insert: (table: unknown) => ({ values: async (v: unknown) => { if (table === schema.checkinPings) pingRows.push(v); } }),
  execute: async (query: SQL) => {
    const q = dialect.sqlToQuery(query);
    if (!/insert into "alerts"/i.test(q.sql)) throw new Error(`unexpected statement: ${q.sql}`);
    alertInserts += 1;
    return { rows: [{ id: `alert-${alertInserts}`, found: true, alert_mode: null }] };
  },
  update: (table: unknown) => ({ set: (v: Record<string, unknown>) => {
    const done = async () => { if (table === schema.checkinJobs) { jobUpdates.push(v); rows = rows.map((r) => ({ ...r, ...v }) as typeof r); } return rows; };
    return { where: () => Object.assign(done(), { returning: () => done() }) };
  } }),
};

beforeEach(() => {
  rows = [];
  jobUpdates = [];
  pingRows = [];
  alertInserts = 0;
  vi.clearAllMocks();
  vi.stubEnv("SP_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(alertMuted).mockResolvedValue(false);
  vi.mocked(pagerEnabled).mockReturnValue(false);
  vi.mocked(pageGithub).mockResolvedValue({ ok: true });
  vi.mocked(deliverToPerson).mockResolvedValue([{ kind: "email", label: "account email", ok: true }] as never);
});

const sweepAt = (ms: number) => { sweepNow = ms; return sweepQuietJobs(ms); };

describe("quiet while paused", () => {
  it("a job overdue on its old clock with paused_until one hour ahead is not marked late or down and gets no alert", async () => {
    rows = [job(new Date(T0 + HOUR))];
    expect(await sweepAt(T0)).toEqual({ late: 0, down: 0 });
    expect(jobUpdates).toEqual([]);
    expect(alertInserts).toBe(0);
    expect(deliverToPerson).not.toHaveBeenCalled();
  });

  it("one minute after paused_until it waits for its period plus grace from paused_until, then alerts", async () => {
    const pausedUntil = T0 + HOUR;
    rows = [job(new Date(pausedUntil))];
    expect(await sweepAt(pausedUntil + MIN)).toEqual({ late: 0, down: 0 });
    expect(await sweepAt(pausedUntil + 65 * MIN)).toEqual({ late: 1, down: 0 });
    expect(alertInserts).toBe(0);
    expect(jobUpdates.every((u) => !("nextDueAt" in u))).toBe(true);
    expect(await sweepAt(pausedUntil + 71 * MIN)).toEqual({ late: 0, down: 1 });
    expect(alertInserts).toBe(1);
    expect(deliverToPerson).toHaveBeenCalledTimes(1);
    expect(jobUpdates.at(-1)).toMatchObject({ status: "down", missCount: 1, nextDueAt: new Date(pausedUntil + 120 * MIN) });
  });

  it("a fail ping during the pause writes a ping row and no alerts row", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: T0 });
    rows = [job(new Date(T0 + HOUR))];
    const r = await recordPing("tok_1", "fail", "quota reached", T0).finally(() => vi.useRealTimers());
    expect(r.ok).toBe(true);
    expect(pingRows).toHaveLength(1);
    expect(pingRows[0]).toMatchObject({ kind: "fail", note: "quota reached" });
    expect(alertInserts).toBe(0);
    expect(deliverToPerson).not.toHaveBeenCalled();
  });
});
