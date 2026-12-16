import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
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

// The ping that carried counts is stored on its own row; the buckets mock keeps the rolling 24h sum, as the real table does.
const now = Date.parse("2026-12-15T12:00:00.000Z");
const day = 86_400_000;
const labels = { factory: null, metricName: null };
let totals: { ok: number; failed: number };
let row: Record<string, unknown>;

const base = {
  id: "job-1", userId: "user-1", name: "Daily batch", factory: null, metricName: null, token: "secret", periodMinutes: 1440, graceMinutes: 10,
  project: null, owner: null, alertMode: null, maxRunMinutes: null, minCount: null, failRateThreshold: 10, failRateMinAttempts: 5,
  failRateBreached: false, failRateBreachedAt: null, failRateReason: null, failRateWindow: null, lastOk: null, lastFailed: null,
  valueMode: "total", valueCap: null, valueReset: null,
  dailyThreshold: null, milestone: null, source: "manual", externalRef: null, path: null, schedule: null, timeZone: null, probe: null,
  evidenceState: null, status: "up", lastPingAt: new Date(now - day), lastPingKind: "ok", lastNote: null,
  nextDueAt: new Date(now + 60_000), missCount: 0, pausedUntil: null, fallback: null, createdAt: new Date(now - 3 * day), updatedAt: new Date(now - day),
};

const db = {
  select: () => ({ from: (table: unknown) => ({ where: (_condition: SQL) => {
    if (table === schema.checkinJobs) return { limit: async () => [row] };
    if (table === schema.checkinCountBuckets) return { groupBy: async () => [{ jobId: row.id, ...totals }] };
    if (table === schema.user) return { limit: async () => [{ email: "person@example.com" }] };
    if (table === schema.alerts) return { limit: async () => [{ id: "told" }] };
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
      row = { ...row, ...values };
      return { returning: async () => [row] };
    }
    return Promise.resolve();
  } }) }),
};

const ping = (at: number, ok: number | null, failed: number | null) => recordPing("secret", "ok", null, at, null, null, {}, labels, { ok, failed });
const kinds = () => vi.mocked(insertJobAlert).mock.calls.map((call) => call[1].kind);

beforeEach(() => {
  totals = { ok: 0, failed: 0 };
  row = { ...base };
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(insertJobAlert).mockImplementation(async (_db, input) => ({ id: `${input.kind}-${input.key}`, found: true, mode: null }));
  vi.mocked(deliverToPerson).mockResolvedValue([{ kind: "email", label: "account email", ok: true }] as never);
});

describe("failRateWindow ping", () => {
  beforeEach(() => { row = { ...base, failRateWindow: "ping" }; });

  it("breaches on today's ping alone (15%), not diluted by yesterday's clean batch", async () => {
    await ping(now - day, 20, 0);
    expect(row).toMatchObject({ failRateBreached: false });
    await ping(now, 17, 3);
    expect(row).toMatchObject({ status: "down", failRateBreached: true, failRateReason: "fail rate 15% (3 of 20) on the last ping, limit 10%", lastOk: 17, lastFailed: 3 });
    expect(kinds()).toEqual(["job_failed"]);
  });

  it("recovers when the next ping is clean", async () => {
    await ping(now - day, 20, 0);
    await ping(now, 17, 3);
    await ping(now + day, 20, 0);
    expect(row).toMatchObject({ status: "up", failRateBreached: false, failRateReason: null, lastOk: 20, lastFailed: 0 });
    expect(kinds()).toEqual(["job_failed", "job_recovered"]);
  });

  it("does not breach under the minimum attempts", async () => {
    await ping(now, 1, 3);
    expect(row).toMatchObject({ status: "up", failRateBreached: false });
    expect(kinds()).toEqual([]);
  });

  it("keeps the breach, reason and time on a ping without counts, with no recovery alert", async () => {
    await ping(now, 17, 3);
    const { failRateBreachedAt, failRateReason } = row;
    await recordPing("secret", "start", null, now + 60_000, null, null, {}, labels, { ok: null, failed: null });
    await ping(now + 120_000, null, null);
    expect(row).toMatchObject({ status: "down", failRateBreached: true, failRateBreachedAt, failRateReason, lastOk: 17, lastFailed: 3 });
    expect(kinds()).toEqual(["job_failed"]);
  });

  it("a counted ping under the minimum attempts never clears a breach, however it looks", async () => {
    for (const [ok, failed] of [[1, 3], [1, 0]]) {
      row = { ...base, failRateWindow: "ping" };
      vi.mocked(insertJobAlert).mockClear();
      await ping(now, 17, 3);
      const { failRateBreachedAt, failRateReason } = row;
      await ping(now + day, ok, failed);
      expect(row).toMatchObject({ status: "down", failRateBreached: true, failRateBreachedAt, failRateReason, lastOk: ok, lastFailed: failed });
      expect(kinds()).toEqual(["job_failed"]);
    }
  });

  it("a counted ping at or over the minimum still recovers a breach", async () => {
    await ping(now, 17, 3);
    await ping(now + day, 20, 0);
    expect(row).toMatchObject({ failRateBreached: false });
    expect(kinds()).toEqual(["job_failed", "job_recovered"]);
  });

  it("stays breached when switched from 24h to ping while breached, until a counted ping clears it", async () => {
    row = { ...base, failRateWindow: "ping", status: "down", failRateBreached: true, failRateBreachedAt: new Date(now - 3_600_000), failRateReason: "fail rate 15% (3 of 20) over 24h, limit 10%", lastOk: null, lastFailed: null };
    await recordPing("secret", "start", null, now, null, null, {}, labels, { ok: null, failed: null });
    await ping(now + 60_000, null, null);
    expect(row).toMatchObject({ status: "down", failRateBreached: true, failRateReason: "fail rate 15% (3 of 20) over 24h, limit 10%" });
    expect(kinds()).toEqual([]);
    await ping(now + day, 20, 0);
    expect(row).toMatchObject({ status: "up", failRateBreached: false, failRateReason: null });
    expect(kinds()).toEqual(["job_recovered"]);
  });

  it("words the recovery on the last ping, not 24h", async () => {
    await ping(now, 17, 3);
    await ping(now + day, 20, 0);
    expect(vi.mocked(deliverToPerson).mock.calls.at(-1)?.[1].text).toContain("fail rate on the last ping is back within its 10% limit");
  });
});

describe("failRateWindow default", () => {
  it("still sums the rolling 24h: the same two pings do not breach (7.5%)", async () => {
    await ping(now - day, 20, 0);
    await ping(now, 17, 3);
    expect(row).toMatchObject({ status: "up", failRateBreached: false, failRateReason: null });
    expect(kinds()).toEqual([]);
  });

  it("keeps the 24h wording byte for byte", async () => {
    await ping(now, 9, 1);
    await ping(now + 60_000, 0, 1);
    expect(row).toMatchObject({ failRateReason: "fail rate 18.2% (2 of 11) over 24h, limit 10%" });
    await ping(now + 120_000, 100, 0);
    expect(vi.mocked(deliverToPerson).mock.calls.at(-1)?.[1].text).toContain("24h fail rate is back within its 10% limit");
  });

  it("treats an explicit 24h like null", async () => {
    row = { ...base, failRateWindow: "24h" };
    await ping(now - day, 20, 0);
    await ping(now, 17, 3);
    expect(row).toMatchObject({ failRateBreached: false });
  });

  it("leaves plain check-ins without counts untouched, in either mode", async () => {
    for (const failRateWindow of [null, "ping"]) {
      row = { ...base, failRateWindow };
      vi.mocked(insertJobAlert).mockClear();
      await ping(now, null, null);
      expect(row).toMatchObject({ status: "up", failRateBreached: false, failRateReason: null, lastOk: null, lastFailed: null });
      expect(totals).toEqual({ ok: 0, failed: 0 });
      expect(insertJobAlert).not.toHaveBeenCalled();
    }
  });
});
