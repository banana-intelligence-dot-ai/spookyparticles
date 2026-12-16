/** A schedule renamed on the same path (a legacy cron named by its path, then a Vercel Schedule with its own name) keeps its one job. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("./pager", () => ({ pagerEnabled: vi.fn(), pageGithub: vi.fn() }));
vi.mock("./alerts/channels", () => ({ matchesProject: (a: string, b: string) => a === b, deliverToAll: vi.fn() }));

const { scheduleOwner, syncScheduleJobs } = await import("./vercel-watch");

const OLD_REF = "prj_1:/api/cron/watch:/api/cron/watch";
const NEW_REF = "prj_1:/api/cron/watch:watch";
const job = (over: Record<string, unknown> = {}) => ({
  id: "job-1", userId: "u1", source: "vercel", externalRef: OLD_REF, path: "/api/cron/watch", vercelProjectId: "prj_1", schedule: "*/5 * * * *", timeZone: null,
  status: "up", lastNote: null, lastPingAt: new Date("2026-12-14T00:00:00Z"), lastPingKind: "ok", missCount: 0, nextDueAt: new Date("2026-12-15T00:00:00Z"),
  lastEvidenceCheckedAt: null, evidenceState: "ok", vercelConnectionId: "conn-1", ...over,
});
const renamed = { name: "watch", path: "/api/cron/watch", schedule: "*/5 * * * *", method: "GET", timeZone: null, jitterMinutes: 0 };

let rows: ReturnType<typeof job>[];
let inserts: Record<string, unknown>[];
let updates: Record<string, unknown>[];
const fakeDb = () => ({
  select: () => ({ from: (t: unknown) => ({ where: async () => (t === schema.checkinJobs ? rows : [{ id: "conn-1" }]) }) }),
  insert: () => ({ values: (v: Record<string, unknown>) => ({ onConflictDoUpdate: async () => { inserts.push(v); } }) }),
  update: () => ({ set: (v: Record<string, unknown>) => ({ where: async () => { updates.push(v); Object.assign(rows[0], v); } }) }),
});
const sync = () => syncScheduleJobs({ userId: "u1", connectionId: "conn-1", projectId: "prj_1", projectName: "site", scopeId: "user:1", deploymentId: "d1", hasProduction: true, schedules: [renamed], schedulesKnown: true });

beforeEach(() => { rows = [job()]; inserts = []; updates = []; vi.mocked(getDb).mockReturnValue(fakeDb() as never); });

describe("a schedule renamed on the same path", () => {
  it("adopts the existing job by id: new ref, no second job, never paused as removed", async () => {
    await sync();
    expect(inserts).toHaveLength(0);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "job-1", externalRef: NEW_REF });
    expect(updates.some((u) => u.status === "paused")).toBe(false);
    expect(rows[0].status).not.toBe("paused");
  });

  it("lifts a pause the sync made for 'schedule removed', and only that", async () => {
    rows = [job({ status: "paused", lastNote: "auto: schedule removed from the project" })];
    await sync();
    expect(rows[0]).toMatchObject({ externalRef: NEW_REF, status: "up" });
    rows = [job({ status: "paused", lastNote: "gone on holiday" })];
    updates = [];
    await sync();
    expect(rows[0]).toMatchObject({ externalRef: NEW_REF, status: "paused", lastNote: "gone on holiday" });
  });

  it("still folds two schedules on one path into one job", async () => {
    rows = [];
    await syncScheduleJobs({ userId: "u1", connectionId: "conn-1", projectId: "prj_1", projectName: "site", scopeId: "user:1", deploymentId: "d1", hasProduction: true, schedules: [renamed, { ...renamed, name: "watch-2" }], schedulesKnown: true });
    expect(inserts).toHaveLength(1);
  });
});

describe("a retired job that already holds the new ref", () => {
  const retiredHolder = () => job({ id: "job-0", externalRef: NEW_REF, status: "retired" });

  it("never wins over the live job on the same path: the live one is adopted", () => {
    const live = job();
    const r = scheduleOwner([retiredHolder(), live], new Set(), new Set([NEW_REF]), NEW_REF, "/api/cron/watch", new Set());
    expect(r).toMatchObject({ kind: "own", adopt: { id: "job-1" }, job: { id: "job-1" } });
  });

  it("keeps the live job watched and unpaused; the retired one is left alone", async () => {
    rows = [job(), retiredHolder()];
    await sync();
    expect(inserts).toHaveLength(0);
    expect(rows[0]).toMatchObject({ id: "job-1", externalRef: OLD_REF });
    expect(rows[0].status).not.toBe("paused");
    expect(rows[1]).toMatchObject({ id: "job-0", status: "retired" });
    expect(updates.some((u) => u.status === "paused")).toBe(false);
  });

  it("with no live holder, the retired job still stays retired", () => {
    expect(scheduleOwner([retiredHolder()], new Set(), new Set([NEW_REF]), NEW_REF, "/api/cron/watch", new Set())).toMatchObject({ kind: "own", adopt: null, job: { id: "job-0" } });
  });
});
