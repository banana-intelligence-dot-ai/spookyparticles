/** One watched cron is one project and path. Its schedules are a union: the job is due at the earliest next run of any of them. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("./pager", () => ({ pagerEnabled: vi.fn(), pageGithub: vi.fn() }));
vi.mock("./alerts/channels", () => ({ matchesProject: (a: string, b: string) => a === b, deliverToAll: vi.fn() }));
const m = vi.hoisted(() => ({ recordPing: vi.fn(async () => undefined), sweepQuietJobs: vi.fn(async () => ({ late: 0, down: 1 })), evidence: [] as { atMs: number; path: string; status: number }[] }));
vi.mock("@/lib/checkins", async (original) => ({ ...await original<typeof import("@/lib/checkins")>(), recordPing: m.recordPing, sweepQuietJobs: m.sweepQuietJobs }));
vi.mock("@/lib/connections", () => ({ getAccessToken: async () => "tok" }));
vi.mock("@/lib/providers/vercel-query", () => ({ queryRequestCounts: async () => ({ ok: true, evidence: m.evidence }) }));

const { joinSchedules, parseSchedules, nextOfSchedules, expectedOfSchedules, scheduleLabel, tightestSchedule, scheduleList } = await import("./schedule-list");
const { syncScheduleJobs, sweepVercelSchedules } = await import("./vercel-watch");
const { pingDueAt } = await import("./checkins");

const at = (hhmm: string, day = "2026-12-15") => Date.parse(`${day}T${hhmm}:00Z`);
const NINE = "0 9 * * *";
const THREE = "0 15 * * *";
const BOTH = `${THREE}\n${NINE}`; // stored sorted
const sched = (name: string, schedule: string, over: Record<string, unknown> = {}) => ({ name, path: "/api/cron/x", schedule, method: "GET", timeZone: null, jitterMinutes: 0, ...over });

describe("the schedule list", () => {
  it("a single schedule is stored and read exactly as before", () => {
    expect(joinSchedules([{ schedule: NINE, timeZone: null }], null)).toBe(NINE);
    expect(parseSchedules(NINE, "UTC")).toEqual([{ schedule: NINE, timeZone: "UTC" }]);
    expect(nextOfSchedules(NINE, at("09:00"), "UTC")).toBe(at("09:00", "2026-12-16"));
    expect(scheduleLabel(NINE)).toBe(NINE);
  });

  it("two schedules join sorted and stable, and keep a zone that differs from the job's", () => {
    expect(joinSchedules([{ schedule: THREE, timeZone: null }, { schedule: NINE, timeZone: null }], null)).toBe(BOTH);
    const joined = joinSchedules([{ schedule: NINE, timeZone: null }, { schedule: THREE, timeZone: "America/Chicago" }], null);
    expect(parseSchedules(joined, "UTC")).toEqual(expect.arrayContaining([{ schedule: NINE, timeZone: "UTC" }, { schedule: THREE, timeZone: "America/Chicago" }]));
  });

  it("next is the earliest run of any schedule, and expected runs are the sorted union, one per schedule even when two land in the same minute", () => {
    expect(nextOfSchedules(BOTH, at("08:00"), "UTC")).toBe(at("09:00"));
    expect(nextOfSchedules(BOTH, at("09:00"), "UTC")).toBe(at("15:00"));
    expect(nextOfSchedules(BOTH, at("15:00"), "UTC")).toBe(at("09:00", "2026-12-16"));
    expect(expectedOfSchedules(`${NINE}\n0 * * * *`, at("08:00") - 1, at("10:00"), 50, "UTC")).toEqual([at("08:00"), at("09:00"), at("09:00"), at("10:00")]);
    expect(nextOfSchedules("not a cron\nalso not", at("08:00"), "UTC")).toBeNull();
  });

  it("the tightest schedule sets the period", () => {
    expect(tightestSchedule(`${NINE}\n0 * * * *`, "UTC", at("08:00"))).toEqual({ schedule: "0 * * * *", periodMinutes: 60, index: 1 });
    expect(tightestSchedule(BOTH, "UTC", at("08:00")).periodMinutes).toBe(1440);
  });

  it("a label shows each schedule", () => {
    expect(scheduleLabel(BOTH)).toBe(`${THREE} + ${NINE}`);
  });
});

describe("a ping or a miss moves a union job to the next run of any schedule", () => {
  it("a check-in at the 09:00 run makes the job due at 15:00, not tomorrow 09:00", () => {
    expect(pingDueAt("ok", 1440, null, at("09:01"), BOTH, "UTC", "vercel")).toBe(at("15:00"));
    expect(pingDueAt("ok", 1440, null, at("15:01"), BOTH, "UTC", "vercel")).toBe(at("09:00", "2026-12-16"));
  });
  it("a single-schedule Vercel job is exactly as master: one period after the ping", () => {
    expect(pingDueAt("ok", 1440, null, at("09:01"), NINE, "UTC", "vercel")).toBe(at("09:01") + 1440 * 60_000);
  });
});

let rows: Record<string, unknown>[];
let inserts: Record<string, unknown>[];
let updates: Record<string, unknown>[];
const fakeDb = () => ({
  select: () => ({ from: (t: unknown) => ({ where: async () => (t === schema.checkinJobs ? rows : t === schema.connections ? [{ id: "conn-1", userId: "u1", status: "active", scopes: [], encryptedAccessToken: "x" }] : []) }) }),
  insert: () => ({ values: (v: Record<string, unknown>) => ({ onConflictDoUpdate: async () => { inserts.push(v); } }) }),
  update: () => ({ set: (v: Record<string, unknown>) => ({ where: async () => { updates.push(v); } }) }),
});
const job = (over: Record<string, unknown> = {}) => ({
  id: "job-1", userId: "u1", source: "vercel", externalRef: "prj_1:/api/cron/x:a", path: "/api/cron/x", vercelProjectId: "prj_1", schedule: BOTH, timeZone: null,
  status: "up", lastNote: null, lastPingAt: null, lastPingKind: null, missCount: 0, nextDueAt: new Date(at("09:00")), periodMinutes: 1440, graceMinutes: 65,
  lastEvidenceCheckedAt: new Date(at("08:00")), evidenceState: "ok", vercelConnectionId: "conn-1", scopeId: "user:1", vercelScopeId: "user:1", token: "tok1", ...over,
});
const sync = (schedules: ReturnType<typeof sched>[]) => syncScheduleJobs({ userId: "u1", connectionId: "conn-1", projectId: "prj_1", projectName: "site", scopeId: "user:1", deploymentId: "d1", hasProduction: true, schedules, schedulesKnown: true });

beforeEach(() => { rows = []; inserts = []; updates = []; m.evidence = []; m.recordPing.mockClear(); m.sweepQuietJobs.mockClear(); vi.mocked(getDb).mockReturnValue(fakeDb() as never); vi.useFakeTimers(); vi.setSystemTime(at("10:00")); });
afterEach(() => vi.useRealTimers());

describe("sync", () => {
  it("two schedules on one path make one job that watches both, due at the earlier next run", async () => {
    await sync([sched("a", NINE), sched("b", THREE)]);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({ path: "/api/cron/x", schedule: BOTH, periodMinutes: 1440, graceMinutes: 65 });
    expect((inserts[0].nextDueAt as Date).getTime()).toBe(at("15:00"));
  });

  it("an hourly and a daily schedule take the hourly period, plus the largest jitter of the two", async () => {
    await sync([sched("a", "0 * * * *", { jitterMinutes: 2 }), sched("b", NINE, { jitterMinutes: 9 })]);
    expect(inserts[0]).toMatchObject({ periodMinutes: 60, graceMinutes: 19 });
    expect((inserts[0].nextDueAt as Date).getTime()).toBe(at("11:00"));
  });

  it("a single schedule is exactly as master", async () => {
    await sync([sched("a", NINE)]);
    expect(inserts[0]).toMatchObject({ schedule: NINE, periodMinutes: 1440, graceMinutes: 65 });
    expect((inserts[0].nextDueAt as Date).getTime()).toBe(at("09:00", "2026-12-16"));
  });

  it("a second sync with the same two schedules changes nothing about the due time", async () => {
    rows = [job({ nextDueAt: new Date(at("15:00")) })];
    await sync([sched("a", NINE), sched("b", THREE)]);
    expect(inserts.map((i) => i.externalRef)).toEqual(["prj_1:/api/cron/x:a"]);
    const set = inserts[0];
    expect((set.nextDueAt as Date).getTime()).toBe(at("15:00"));
    expect(set.status).toBe("up");
  });

  it("does not throw when a user already holds two pre-index jobs on one path: one keeps the path, the other is paused", async () => {
    rows = [job({ schedule: NINE, externalRef: "prj_1:/api/cron/x:a" }), job({ id: "job-2", schedule: THREE, externalRef: "prj_1:/api/cron/x:b" })];
    await expect(sync([sched("a", NINE), sched("b", THREE)])).resolves.toEqual({ pathConflicts: 0 });
    expect(inserts.map((i) => i.externalRef)).toEqual(["prj_1:/api/cron/x:a"]);
    expect(updates.filter((u) => u.status === "paused")).toHaveLength(1);
    expect(String(updates.find((u) => u.status === "paused")?.lastNote)).toMatch(/^auto:/);
  });
});

describe("the sweep reads every schedule of the path", () => {
  const run = (rowOver: Record<string, unknown> = {}, now = at("09:05")) => { rows = [job(rowOver)]; return sweepVercelSchedules(now); };

  it("a 09:00 run moves the job to 15:00", async () => {
    m.evidence = [{ atMs: at("09:00"), path: "/api/cron/x", status: 200 }];
    await run();
    expect(m.recordPing).toHaveBeenCalledTimes(1);
    expect(m.sweepQuietJobs).not.toHaveBeenCalled();
    expect((updates.find((u) => u.nextDueAt)?.nextDueAt as Date).getTime()).toBe(at("15:00"));
  });

  it("a missed 15:00 run alerts even though 09:00 pinged", async () => {
    m.evidence = [{ atMs: at("09:00"), path: "/api/cron/x", status: 200 }];
    await run({}, at("09:05"));
    expect(m.recordPing).toHaveBeenCalledTimes(1);
    const due = updates.find((u) => u.nextDueAt)!.nextDueAt as Date;
    expect(due.getTime()).toBe(at("15:00"));
    updates = [];
    await run({ nextDueAt: due }, at("16:30"));
    expect(m.recordPing).toHaveBeenCalledTimes(1);
    expect(m.sweepQuietJobs).toHaveBeenCalledTimes(1);
    expect((updates.filter((u) => u.nextDueAt).at(-1)?.nextDueAt as Date).getTime()).toBe(at("09:00", "2026-12-16"));
  });

  it("a single-schedule job moves a day after its run, as master", async () => {
    m.evidence = [{ atMs: at("09:00"), path: "/api/cron/x", status: 200 }];
    await run({ schedule: NINE });
    expect((updates.find((u) => u.nextDueAt)?.nextDueAt as Date).getTime()).toBe(at("09:00", "2026-12-16"));
  });
});

describe("review round: union edge cases", () => {
  it("a zone on one schedule is honoured: 09:00 UTC and 09:00 Chicago are two runs six hours apart", () => {
    const stored = joinSchedules([{ schedule: NINE, timeZone: null }, { schedule: NINE, timeZone: "America/Chicago" }], null);
    expect(nextOfSchedules(stored, at("08:00"), "UTC")).toBe(at("09:00"));
    expect(nextOfSchedules(stored, at("09:00"), "UTC")).toBe(at("15:00"));
    expect(nextOfSchedules(stored, at("15:00"), "UTC")).toBe(at("09:00", "2026-12-16"));
  });

  it("a union across a DST change: New York 09:00 and 21:00 on the night the clocks go forward", async () => {
    const day = "2027-03-14";
    m.evidence = [{ atMs: Date.parse(`${day}T13:00:00Z`), path: "/api/cron/x", status: 200 }];
    rows = [job({ schedule: "0 21 * * *\n0 9 * * *", timeZone: "America/New_York", nextDueAt: new Date(Date.parse(`${day}T13:00:00Z`)), lastEvidenceCheckedAt: new Date(Date.parse(`${day}T12:00:00Z`)) })];
    await sweepVercelSchedules(Date.parse(`${day}T13:05:00Z`));
    expect(m.recordPing).toHaveBeenCalledTimes(1);
    expect((updates.find((u) => u.nextDueAt)?.nextDueAt as Date).toISOString()).toBe("2027-03-15T01:00:00.000Z");
  });

  it("a schedule that never fires mixed with one that does: the one that fires is watched", async () => {
    const never = "0 0 31 2 *";
    expect(nextOfSchedules(`${never}\n${NINE}`, at("08:00"), "UTC")).toBe(at("09:00"));
    expect(expectedOfSchedules(`${never}\n${NINE}`, at("08:00"), at("10:00"), 10, "UTC")).toEqual([at("09:00")]);
    await sync([sched("a", never), sched("b", NINE)]);
    expect(inserts[0].status).toBe("up");
    expect((inserts[0].nextDueAt as Date).getTime()).toBe(at("09:00", "2026-12-16"));
  });

  it("a path with one readable schedule and one unreadable (@daily): kept, due at the readable one, never paused", async () => {
    await sync([sched("a", NINE), sched("b", "@daily")]);
    expect(inserts[0].status).toBe("up");
    expect((inserts[0].nextDueAt as Date).getTime()).toBe(at("09:00", "2026-12-16"));
  });

  it("a path where no schedule is readable is paused, as master pauses an unreadable single cron", async () => {
    await sync([sched("a", "MON-FRI"), sched("b", "@daily")]);
    expect(inserts[0].status).toBe("paused");
    await sync([sched("c", "@daily")]);
    expect(inserts[1].status).toBe("paused");
  });

  it("two identical crons are one schedule, stored as the plain cron", async () => {
    await sync([sched("a", NINE), sched("b", NINE)]);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({ schedule: NINE, periodMinutes: 1440, graceMinutes: 65 });
  });

  it("grace is the tightest period's base plus the largest jitter, whatever order the schedules arrive in", async () => {
    const hourly = sched("a", "30 * * * *", { jitterMinutes: 15 });
    const daily = sched("b", NINE, { jitterMinutes: 0 });
    await sync([hourly, daily]);
    await sync([daily, hourly]);
    expect(inserts).toHaveLength(2);
    for (const i of inserts) expect(i).toMatchObject({ periodMinutes: 60, graceMinutes: 25 });
  });

  it("runs that land in the same minute are judged one by one: a 500 cannot hide behind a 200", async () => {
    m.evidence = [{ atMs: at("09:00"), path: "/api/cron/x", status: 200 }, { atMs: at("09:00"), path: "/api/cron/x", status: 500 }];
    rows = [job({ schedule: `${NINE}\n0 * * * *`, nextDueAt: new Date(at("09:00")) })];
    await sweepVercelSchedules(at("09:05"));
    const kinds = m.recordPing.mock.calls.map((c) => (c as unknown as unknown[])[1]).sort();
    expect(kinds).toEqual(["fail"]);
    expect(m.sweepQuietJobs).not.toHaveBeenCalled();
  });

  it("legacy duplicates: the job with the newest check-in keeps the path, whatever the order of the rows", async () => {
    const a = job({ id: "job-a", schedule: NINE, externalRef: "prj_1:/api/cron/x:a", lastPingAt: new Date(at("07:00")) });
    const b = job({ id: "job-b", schedule: THREE, externalRef: "prj_1:/api/cron/x:b", lastPingAt: new Date(at("08:00")) });
    for (const order of [[a, b], [b, a]]) {
      rows = order.map((r) => ({ ...r })); inserts = []; updates = [];
      await sync([sched("a", NINE), sched("b", THREE)]);
      expect(inserts.map((i) => i.externalRef)).toEqual(["prj_1:/api/cron/x:b"]);
      expect(updates.filter((u) => u.status === "paused")).toHaveLength(1);
    }
  });

  it("legacy duplicates with equal history: the lowest id keeps the path, every time", async () => {
    for (const order of [["job-1", "job-2"], ["job-2", "job-1"]]) {
      rows = order.map((id) => job({ id, externalRef: `prj_1:/api/cron/x:${id === "job-1" ? "a" : "b"}`, schedule: id === "job-1" ? NINE : THREE })); inserts = []; updates = [];
      await sync([sched("a", NINE), sched("b", THREE)]);
      expect(inserts.map((i) => i.externalRef)).toEqual(["prj_1:/api/cron/x:a"]);
    }
  });
});

describe("the job views show the list, and keep the old text field", () => {
  it("one schedule: a list of one in the job's zone", () => {
    expect(scheduleList(NINE, "Europe/Paris")).toEqual([{ cron: NINE, timeZone: "Europe/Paris" }]);
    expect(scheduleList(null, null)).toEqual([]);
  });
  it("several: each with its own zone", () => {
    const stored = joinSchedules([{ schedule: NINE, timeZone: null }, { schedule: THREE, timeZone: "America/Chicago" }], null);
    expect(scheduleList(stored, null)).toEqual(expect.arrayContaining([{ cron: NINE, timeZone: "UTC" }, { cron: THREE, timeZone: "America/Chicago" }]));
  });
});

describe("two schedules due in the same minute are judged as a group", () => {
  const two = [at("09:00"), at("09:00")];
  const GRACE = 65 * 60_000;
  it("one 200 logged: both runs are ok and nothing is missed", async () => {
    const { decideRuns } = await import("./vercel-schedules");
    const out = decideRuns(two, [{ atMs: at("09:00"), path: "/api/cron/x", status: 200 }], "/api/cron/x", GRACE, at("12:00"));
    expect(out.map((d) => d.kind)).toEqual(["ok", "ok"]);
  });
  it("a 200 and a 500: fail, so a 500 never hides", async () => {
    const { decideRuns } = await import("./vercel-schedules");
    const out = decideRuns(two, [{ atMs: at("09:00"), path: "/api/cron/x", status: 200 }, { atMs: at("09:00"), path: "/api/cron/x", status: 500 }], "/api/cron/x", GRACE, at("12:00"));
    expect(out.map((d) => d.kind)).toEqual(["fail"]);
    expect(out[0].status).toBe(500);
  });
  it("nothing logged: missed, once", async () => {
    const { decideRuns } = await import("./vercel-schedules");
    const out = decideRuns(two, [], "/api/cron/x", GRACE, at("12:00"));
    expect(out.map((d) => d.kind)).toEqual(["missed"]);
  });
  it("a single run per minute is judged exactly as before", async () => {
    const { decideRuns } = await import("./vercel-schedules");
    const out = decideRuns([at("09:00"), at("10:00")], [{ atMs: at("09:00"), path: "/api/cron/x", status: 200 }], "/api/cron/x", 10 * 60_000, at("12:00"));
    expect(out.map((d) => d.kind)).toEqual(["ok", "missed"]);
  });
});
