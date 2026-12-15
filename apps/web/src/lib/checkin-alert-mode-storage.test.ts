import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { and, eq, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { appendAudit } from "@/lib/audit";
import { updateJob } from "./checkins";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));

const dialect = new PgDialect();
const at = new Date("2026-12-02T12:00:00Z");
const row = {
  id: "job-1", userId: "owner-1", name: "Daily", token: "tok", factory: null, metricName: null,
  project: null, owner: null, alertMode: null, maxRunMinutes: null, minCount: null,
  valueMode: "total", valueCap: null, valueReset: null, dailyThreshold: null, milestone: null,
  periodMinutes: 60, graceMinutes: 5, schedule: null, timeZone: null, probe: null,
  source: "manual", evidenceState: "ok", path: null, status: "up", lastPingAt: at,
  lastPingKind: "ok", lastNote: null, missCount: 0, nextDueAt: at, createdAt: at, updatedAt: at,
};
let saved: Record<string, unknown>[];
const db = {
  select: () => ({ from: (table: unknown) => ({ where: (predicate: SQL) => ({ groupBy: async () => [], limit: async () => {
    const q = dialect.sqlToQuery(predicate);
    return table === schema.checkinJobs && matchesOwnerAndId(q) ? [row] : [];
  } }) }) }),
  update: (table: unknown) => ({ set: (value: Record<string, unknown>) => ({ where: (predicate: SQL) => ({ returning: async () => {
    const q = dialect.sqlToQuery(predicate);
    if (table !== schema.checkinJobs || !matchesOwnerAndId(q)) return [];
    saved.push(value);
    return [{ ...row, ...value }];
  } }) }) }),
};

function matchesOwnerAndId(q: { sql: string; params: unknown[] }): boolean {
  const owner = q.sql.match(/"checkin_jobs"\."user_id"\s*=\s*\$(\d+)/);
  const id = q.sql.match(/"checkin_jobs"\."id"\s*=\s*\$(\d+)/);
  return Boolean(owner && id && q.params[Number(owner[1]) - 1] === "owner-1" && q.params[Number(id[1]) - 1] === "job-1");
}

beforeEach(() => {
  vi.clearAllMocks();
  saved = [];
  vi.mocked(getDb).mockReturnValue(db as never);
});

describe("alert mode storage", () => {
  it("rejects a lookup that puts the owner value on the wrong column", async () => {
    expect(await db.select().from(schema.checkinJobs).where(and(eq(schema.checkinJobs.id, "job-1"), eq(schema.checkinJobs.name, "owner-1"))!).limit()).toEqual([]);
  });
  it("changes only an owner's job and audits the before and after modes", async () => {
    expect(await updateJob("other-user", "job-1", { alertMode: "fixer_only" }, "other")).toBeNull();
    expect(saved).toHaveLength(0);
    expect((await updateJob("owner-1", "job-1", { alertMode: "fixer_only" }, "owner"))?.alertMode).toBe("fixer_only");
    expect(saved).toEqual([expect.objectContaining({ alertMode: "fixer_only" })]);
    expect(appendAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "checkin.updated", userId: "owner-1", before: expect.objectContaining({ alertMode: "normal" }), after: expect.objectContaining({ alertMode: "fixer_only" }) }));
  });
});
