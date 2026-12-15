import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { deliverToAll } from "./alerts/channels";
import { getJob, sweepQuietJobs } from "./checkins";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("./alerts/channels", () => ({ deliverToAll: vi.fn(), matchesProject: (a: string, b: string) => a === b }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));

const dialect = new PgDialect();
const now = Date.parse("2026-12-02T12:00:00Z");
const base = {
  userId: "user-1", name: "Vercel cron", token: "tok", project: "owner/repo", owner: null,
  factory: null, metricName: null, maxRunMinutes: null, minCount: null, valueMode: "total", valueCap: null,
  valueReset: null, dailyThreshold: null, milestone: null, periodMinutes: 60, graceMinutes: 5,
  schedule: null, timeZone: null, probe: null, source: "vercel", evidenceState: "not_readable", path: "/api/cron",
  status: "new", lastPingAt: null, lastPingKind: null, lastNote: null, missCount: 0,
  nextDueAt: null, createdAt: new Date(now - 48 * 3_600_000), updatedAt: new Date(now),
};
const rows = [
  { ...base, id: "normal-1", alertMode: null },
  { ...base, id: "fixer-1", alertMode: "fixer_only" },
];
const db = {
  delete: () => ({ where: async () => undefined }),
  select: () => ({ from: (table: unknown) => ({ where: (predicate: SQL) => {
    if (table === schema.checkinCountBuckets) return { groupBy: async () => [] };
    if (table !== schema.checkinJobs) throw new Error("unexpected table");
    const q = dialect.sqlToQuery(predicate);
    if (q.params.includes("user-1") && q.params.some((p) => p === "normal-1" || p === "fixer-1")) {
      return { limit: async () => rows.filter((r) => q.params.includes(r.id)) };
    }
    // The sweep's status and due-time predicates reject both unreadable new jobs.
    return Promise.resolve(rows.filter((r) => q.params.includes(r.status)));
  } }) }),
};

vi.mocked(getDb).mockReturnValue(db as never);

describe("unreadable Vercel evidence", () => {
  it("keeps both modes paused and creates no alert or person delivery", async () => {
    const normal = await getJob("user-1", "normal-1");
    const fixer = await getJob("user-1", "fixer-1");
    expect(normal?.status).toBe("paused");
    expect(fixer?.status).toBe("paused");
    expect(fixer?.alertMode).toBe("fixer_only");
    expect(await sweepQuietJobs(now)).toEqual({ late: 0, down: 0 });
    expect(deliverToAll).not.toHaveBeenCalled();
  });
});
