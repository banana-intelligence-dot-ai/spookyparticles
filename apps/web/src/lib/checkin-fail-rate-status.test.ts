import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import { jobStatusByToken } from "./checkins";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://x.test" }));

const now = new Date("2026-12-15T12:00:00.000Z");
const job = {
  id: "job-1", userId: "user-1", name: "Nightly", factory: null, metricName: null, token: "secret", periodMinutes: 60, graceMinutes: 10,
  project: null, owner: null, alertMode: null, maxRunMinutes: null, minCount: null, failRateThreshold: 10, failRateMinAttempts: 5,
  failRateBreached: true, failRateBreachedAt: now, failRateReason: "fail rate 20% (2 of 10) over 24h, limit 10%",
  valueMode: "total", valueCap: null, valueReset: null, dailyThreshold: null, milestone: null, source: "manual", externalRef: null,
  path: null, schedule: null, timeZone: null, probe: null, requestMethod: null, vercelConnectionId: null, vercelProjectId: null,
  vercelScopeId: null, vercelDeploymentId: null, lastEvidenceCheckedAt: null, evidenceState: null, status: "down", lastPingAt: now,
  lastPingKind: "ok", lastNote: null, nextDueAt: new Date(now.getTime() + 60 * 60_000), missCount: 0, pausedUntil: null,
  scheduleChangedAt: null, fallback: null, createdAt: now, updatedAt: now,
};

function dbWithCounts(counts: { ok: number | string; failed: number | string } | null) {
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: () => table === schema.checkinJobs
          ? { limit: async () => [job] }
          : { groupBy: async () => counts ? [{ jobId: job.id, ...counts }] : [] },
      }),
    }),
  };
}

beforeEach(() => vi.clearAllMocks());

describe("check-in status fail rate fields", () => {
  it("returns rolling counts and one decimal fail rate", async () => {
    vi.mocked(getDb).mockReturnValue(dbWithCounts({ ok: "9", failed: "1" }) as never);
    await expect(jobStatusByToken("secret", now.getTime())).resolves.toMatchObject({ okCount24h: 9, failedCount24h: 1, failRate24h: 10, failRateBreached: true, lastNote: job.failRateReason });
  });

  it("returns null count fields when no counted pings are in the window", async () => {
    vi.mocked(getDb).mockReturnValue(dbWithCounts(null) as never);
    await expect(jobStatusByToken("secret", now.getTime())).resolves.toMatchObject({ okCount24h: null, failedCount24h: null, failRate24h: null });
  });
});
