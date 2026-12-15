import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/db";
import { deliverToPerson } from "./alerts/person";
import { insertJobAlert } from "./alerts/job-alert";
import { recordPing } from "./checkins";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./alerts/job-alert", () => ({ insertJobAlert: vi.fn() }));
vi.mock("./alerts/person", () => ({ deliverToPerson: vi.fn(), markSuppressed: vi.fn() }));
vi.mock("./mutes", () => ({ alertMuted: vi.fn().mockResolvedValue(false) }));
vi.mock("./pager", () => ({ pagerEnabled: vi.fn(() => false), pageGithub: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://x.test" }));

const now = Date.parse("2026-12-15T12:00:00.000Z");
const dialect = new PgDialect();
const queryDates = (condition: SQL) => dialect.sqlToQuery(condition).params.flatMap((value) => {
  const date = value instanceof Date ? value : typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) ? new Date(value) : null;
  return date ? [date] : [];
});
let totals: { ok: number; failed: number };
let row: Record<string, unknown>;
let alertRows: { kind: string; createdAt: Date }[];
let staleJobRead: Record<string, unknown> | null;
let rejectBreachClaim: boolean;

const base = {
  id: "job-1", userId: "user-1", name: "Nightly", factory: null, metricName: null, token: "secret", periodMinutes: 60, graceMinutes: 10,
  project: null, owner: null, alertMode: null, maxRunMinutes: null, minCount: null, failRateThreshold: 10, failRateMinAttempts: 5,
  failRateBreached: false, failRateBreachedAt: null, failRateReason: null, valueMode: "total", valueCap: null, valueReset: null,
  dailyThreshold: null, milestone: null, source: "manual", externalRef: null, path: null, schedule: null, timeZone: null, probe: null,
  evidenceState: null, status: "up", lastPingAt: new Date(now - 60_000), lastPingKind: "ok", lastNote: null,
  nextDueAt: new Date(now + 60 * 60_000), missCount: 0, pausedUntil: null, fallback: null, createdAt: new Date(now - 86_400_000), updatedAt: new Date(now - 60_000),
};

const db = {
  select: () => ({ from: (table: unknown) => ({ where: (condition: SQL) => {
    if (table === schema.checkinJobs) return { limit: async () => {
      const selected = staleJobRead ?? row;
      staleJobRead = null;
      return [selected];
    } };
    if (table === schema.checkinCountBuckets) return { groupBy: async () => [{ jobId: row.id, ...totals }] };
    if (table === schema.user) return { limit: async () => [{ email: "person@example.com" }] };
    if (table === schema.alerts) return { limit: async () => {
      const [since] = queryDates(condition);
      return alertRows.filter((alert) => !since || alert.createdAt >= since).slice(0, 1).map((_, index) => ({ id: `told-${index}` }));
    } };
    if (table === schema.checkinPings) return { orderBy: () => ({ limit: async () => [{ at: new Date(now) }] }) };
    return { limit: async () => [] };
  } }) }),
  insert: (table: unknown) => ({ values: (values: Record<string, unknown>) => {
    if (table === schema.checkinCountBuckets) return { onConflictDoUpdate: async () => {
      totals.ok += Number(values.okTotal);
      totals.failed += Number(values.failedTotal);
    } };
    return Promise.resolve();
  } }),
  update: (table: unknown) => ({ set: (values: Record<string, unknown>) => ({ where: () => {
    if (table === schema.checkinJobs) {
      if (values.failRateBreached === true && rejectBreachClaim) {
        rejectBreachClaim = false;
        return { returning: async () => [] };
      }
      row = { ...row, ...values };
      return { returning: async () => [row] };
    }
    return Promise.resolve();
  } }) }),
};

beforeEach(() => {
  totals = { ok: 0, failed: 0 };
  row = { ...base };
  alertRows = [];
  staleJobRead = null;
  rejectBreachClaim = false;
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(insertJobAlert).mockImplementation(async (_db, input) => {
    alertRows.push({ kind: input.kind, createdAt: row.updatedAt as Date });
    return { id: `${input.kind}-${input.key}`, found: true, mode: null };
  });
  vi.mocked(deliverToPerson).mockResolvedValue([{ kind: "email", label: "account email", ok: true }] as never);
});

describe("fail rate alert and recovery", () => {
  it("sends a non-silent back alert when ok pings clear a breach", async () => {
    await recordPing("secret", "ok", null, now, null, null, {}, { factory: null, metricName: null }, { ok: 9, failed: 1 });
    await recordPing("secret", "ok", null, now + 60_000, null, null, {}, { factory: null, metricName: null }, { ok: 0, failed: 1 });
    await recordPing("secret", "ok", null, now + 120_000, null, null, {}, { factory: null, metricName: null }, { ok: 1, failed: 0 });
    await recordPing("secret", "ok", null, now + 180_000, null, null, {}, { factory: null, metricName: null }, { ok: 100, failed: 0 });
    expect(vi.mocked(insertJobAlert).mock.calls.map((call) => call[1].kind)).toEqual(["job_failed", "job_recovered"]);
    expect(deliverToPerson).toHaveBeenCalledTimes(2);
    expect(row).toMatchObject({ status: "up", failRateBreached: false, failRateReason: null });
  });

  it("lets only the compare-and-set winner send the breach alert", async () => {
    await recordPing("secret", "ok", null, now, null, null, {}, { factory: null, metricName: null }, { ok: 9, failed: 1 });
    const concurrentRead = { ...row };
    await recordPing("secret", "ok", null, now + 60_000, null, null, {}, { factory: null, metricName: null }, { ok: 0, failed: 1 });
    staleJobRead = concurrentRead;
    rejectBreachClaim = true;
    await recordPing("secret", "ok", null, now + 60_000, null, null, {}, { factory: null, metricName: null }, { ok: 0, failed: 1 });
    expect(vi.mocked(insertJobAlert).mock.calls.filter((call) => call[1].kind === "job_failed")).toHaveLength(1);
    expect(deliverToPerson).toHaveBeenCalledTimes(1);
  });
});
