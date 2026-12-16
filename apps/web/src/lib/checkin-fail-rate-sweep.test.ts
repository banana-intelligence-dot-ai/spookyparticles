import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import { deliverToPerson } from "./alerts/person";
import { insertJobAlert } from "./alerts/job-alert";
import { reevaluateFailRates } from "./checkins";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./alerts/job-alert", () => ({ insertJobAlert: vi.fn() }));
vi.mock("./alerts/person", () => ({ deliverToPerson: vi.fn(), markSuppressed: vi.fn() }));
vi.mock("./mutes", () => ({ alertMuted: vi.fn().mockResolvedValue(false) }));
vi.mock("./pager", () => ({ pagerEnabled: vi.fn(() => false), pageGithub: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://x.test" }));

const dialect = new PgDialect();
const queryDates = (condition: SQL) => dialect.sqlToQuery(condition).params.flatMap((value) => {
  const date = value instanceof Date ? value : typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) ? new Date(value) : null;
  return date ? [date] : [];
});
const now = Date.parse("2026-12-15T12:30:00Z");
const baseJob = {
  id: "job-1", userId: "user-1", name: "Nightly", factory: null, metricName: null, token: "secret", periodMinutes: 60, graceMinutes: 10,
  project: null, owner: null, alertMode: null, maxRunMinutes: null, minCount: null, failRateThreshold: 10, failRateMinAttempts: 5,
  failRateBreached: false, failRateBreachedAt: null, failRateReason: null, valueMode: "total", valueCap: null, valueReset: null,
  dailyThreshold: null, milestone: null, source: "manual", externalRef: null, path: null, schedule: null, timeZone: null, probe: null,
  evidenceState: null, status: "up", lastPingAt: new Date(now - 60_000), lastPingKind: "ok", lastNote: null,
  nextDueAt: new Date(now + 60 * 60_000), missCount: 0, pausedUntil: null, fallback: null, createdAt: new Date(now - 86_400_000), updatedAt: new Date(now - 60_000),
};

let jobs: Record<string, unknown>[];
let buckets: { jobId: string; bucketAt: Date; okTotal: number; failedTotal: number }[];
let candidateSql = "";
let prunedBefore: Date | null;

const db = {
  delete: () => ({ where: async (condition: SQL) => {
    const [cutoff] = queryDates(condition);
    prunedBefore = cutoff;
    buckets = buckets.filter((bucket) => bucket.bucketAt >= cutoff);
  } }),
  select: () => ({ from: (table: unknown) => ({ where: (condition: SQL) => {
    const query = dialect.sqlToQuery(condition);
    if (table === schema.checkinJobs) {
      candidateSql = query.sql;
      const cutoff = queryDates(condition).find((value) => value.getTime() < now)!;
      return Promise.resolve(jobs.filter((job) => job.failRateWindow !== "ping" && (job.failRateBreached === true || buckets.some((bucket) => bucket.jobId === job.id && bucket.bucketAt >= cutoff))));
    }
    if (table === schema.checkinCountBuckets) return { groupBy: async () => {
      const dates = queryDates(condition);
      const [cutoff, through] = dates;
      return jobs.flatMap((job) => {
        const kept = buckets.filter((bucket) => bucket.jobId === job.id && bucket.bucketAt >= cutoff && bucket.bucketAt <= through);
        if (!kept.length) return [];
        return [{ jobId: job.id, ok: String(kept.reduce((sum, bucket) => sum + bucket.okTotal, 0)), failed: String(kept.reduce((sum, bucket) => sum + bucket.failedTotal, 0)) }];
      });
    } };
    if (table === schema.user) return { limit: async () => [{ email: "person@example.com" }] };
    if (table === schema.alerts) return { limit: async () => [{ id: "told" }] };
    return { limit: async () => [] };
  } }) }),
  update: (table: unknown) => ({ set: (values: Record<string, unknown>) => ({ where: (condition: SQL) => ({ returning: async () => {
    if (table !== schema.checkinJobs) return [];
    const id = dialect.sqlToQuery(condition).params.find((value) => jobs.some((job) => job.id === value));
    const index = jobs.findIndex((job) => job.id === id);
    if (index < 0) return [];
    jobs[index] = { ...jobs[index], ...values };
    return [jobs[index]];
  } }) }) }),
};

beforeEach(() => {
  jobs = [];
  buckets = [];
  candidateSql = "";
  prunedBefore = null;
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(insertJobAlert).mockImplementation(async (_db, input) => ({ id: `${input.kind}-${input.key}`, found: true, mode: null }));
  vi.mocked(deliverToPerson).mockResolvedValue([{ kind: "email", label: "account email", ok: true }] as never);
});

describe("reevaluateFailRates", () => {
  it("prunes buckets older than 48 hours and loads only jobs with current buckets or an open breach", async () => {
    jobs = [{ ...baseJob }, { ...baseJob, id: "idle", name: "Idle" }];
    buckets = [
      { jobId: "job-1", bucketAt: new Date(now - 49 * 60 * 60_000), okTotal: 100, failedTotal: 0 },
      { jobId: "job-1", bucketAt: new Date(now - 60 * 60_000), okTotal: 9, failedTotal: 2 },
    ];

    await reevaluateFailRates(now);

    expect(prunedBefore).toEqual(new Date(now - 48 * 60 * 60_000));
    expect(buckets).toHaveLength(1);
    expect(candidateSql).toContain("group by");
    expect(candidateSql).toContain("fail_rate_breached");
    expect(jobs[0]).toMatchObject({ status: "down", failRateBreached: true });
    expect(jobs[1]).toMatchObject({ status: "up", failRateBreached: false });
    expect(vi.mocked(insertJobAlert).mock.calls.map((call) => call[1].kind)).toEqual(["job_failed"]);
  });

  it("leaves a ping-window job to its own pings: the candidate query excludes it", async () => {
    jobs = [{ ...baseJob, failRateWindow: "ping", status: "down", failRateBreached: true, failRateBreachedAt: new Date(now - 60_000), failRateReason: "fail rate 15% (3 of 20) on the last ping, limit 10%" }];

    await reevaluateFailRates(now);

    expect(candidateSql).toMatch(/"fail_rate_window" is null or "checkin_jobs"\."fail_rate_window" <> \$\d+/);
    expect(jobs[0]).toMatchObject({ status: "down", failRateBreached: true, failRateReason: "fail rate 15% (3 of 20) on the last ping, limit 10%" });
    expect(insertJobAlert).not.toHaveBeenCalled();
  });

  it("recovers a breached job after its counted buckets age out", async () => {
    jobs = [{ ...baseJob, status: "down", failRateBreached: true, failRateBreachedAt: new Date(now - 60 * 60_000), failRateReason: "too high" }];

    await reevaluateFailRates(now);

    expect(jobs[0]).toMatchObject({ status: "up", failRateBreached: false, failRateBreachedAt: null, failRateReason: null });
    expect(vi.mocked(insertJobAlert).mock.calls.map((call) => call[1].kind)).toEqual(["job_recovered"]);
    expect(deliverToPerson).toHaveBeenCalledOnce();
  });
});
