/** An install-path cron on several schedules is one manual job, due at the earliest next run of any of them. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/db";
import { deliverToPerson } from "./alerts/person";
import { pageGithub, pagerEnabled } from "./pager";
import { alertMuted } from "./mutes";
import { firstCheckInWindowMs, pingDueAt, schedulePeriodMinutes, sweepQuietJobs } from "./checkins";
import { validateOutcomeInput } from "./probes";
import { expectedOfSchedules, nextOfSchedules, parseSchedules, scheduleList, tightestSchedule } from "./schedule-list";
import { severalSchedulesRefusal } from "./checkin-update";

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
const at = (hhmm: string, day = "2026-12-15") => Date.parse(`${day}T${hhmm}:00Z`);
const T0 = at("00:00");
const NINE = "0 9 * * *";
const BOTH = "0 15 * * *\n0 9 * * *";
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


const unionJob = (over: Record<string, unknown> = {}) => ({ ...job(null), schedule: BOTH, timeZone: "UTC", periodMinutes: 1440, graceMinutes: 65, lastPingAt: new Date(at("09:00")), nextDueAt: new Date(at("15:00")), createdAt: new Date(at("00:00", "2026-12-01")), ...over });

describe("pingDueAt for a manual job on several schedules", () => {
  it("a check-in at the 09:00 run makes the job due at 15:00, not tomorrow 09:00", () => {
    expect(pingDueAt("ok", 1440, null, at("09:01"), BOTH, "UTC", "manual")).toBe(at("15:00"));
    expect(pingDueAt("ok", 1440, null, at("15:01"), BOTH, "UTC", "manual")).toBe(at("09:00", "2026-12-16"));
  });
  it("a single schedule is exactly as master", () => {
    expect(pingDueAt("ok", 1440, null, at("09:01"), NINE, "UTC", "manual")).toBe(at("09:00", "2026-12-16"));
  });
  it("the first check-in window and the period read every schedule", () => {
    expect(firstCheckInWindowMs({ source: "manual", schedule: BOTH, timeZone: "UTC", graceMinutes: 65, createdAt: new Date(at("10:00")) })).toBe(5 * 60 * MIN + 65 * MIN);
    expect(schedulePeriodMinutes(`${NINE}\n0 * * * *`, "UTC", at("08:00"))).toBe(60);
    expect(schedulePeriodMinutes(NINE, "UTC", at("08:00"))).toBe(1440);
  });
});

describe("a missed run of the second schedule alerts", () => {
  it("09:00 pinged, the 15:00 run never did: down once, then due again tomorrow at 09:00", async () => {
    rows = [unionJob() as unknown as (typeof rows)[number]];
    expect(await sweepAt(at("15:30"))).toEqual({ late: 1, down: 0 });
    expect(await sweepAt(at("16:30"))).toEqual({ late: 0, down: 1 });
    expect(alertInserts).toBe(1);
    expect(jobUpdates.at(-1)).toMatchObject({ status: "down", missCount: 1, nextDueAt: new Date(at("09:00", "2026-12-16")) });
  });
  it("a single-schedule job moves a day after the miss, as master", async () => {
    rows = [unionJob({ schedule: NINE, nextDueAt: new Date(at("09:00")) }) as unknown as (typeof rows)[number]];
    expect(await sweepAt(at("11:00"))).toEqual({ late: 0, down: 1 });
    expect(jobUpdates.at(-1)).toMatchObject({ nextDueAt: new Date(at("09:00", "2026-12-16")) });
  });
});

describe("review round: a plain manual job is still master", () => {
  it("a newline cron through the API is stored as one single-line cron", () => {
    expect(validateOutcomeInput("0 9\n* * *", "UTC", null).schedule).toBe("0 9 * * *");
    expect(validateOutcomeInput("  0   9 * * *\t", null, null).schedule).toBe("0 9 * * *");
  });
  it("a newline cron already stored is read as one cron, never as two broken ones", () => {
    expect(parseSchedules("0 9\n* * *", "UTC")).toEqual([{ schedule: "0 9 * * *", timeZone: "UTC" }]);
    expect(scheduleList("0 9\n* * *", null)).toHaveLength(1);
    expect(nextOfSchedules("0 9\n* * *", at("08:00"), "UTC")).toBe(at("09:00"));
  });
  it("a union that cannot be read never gives a 1970 due time: the sweep falls back to the period", async () => {
    rows = [unionJob({ schedule: "bad\nworse", periodMinutes: 60, nextDueAt: new Date(at("15:00")) }) as unknown as (typeof rows)[number]];
    await sweepAt(at("16:30"));
    const due = jobUpdates.at(-1)?.nextDueAt as Date;
    expect(due.getTime()).toBe(at("15:00") + 60 * MIN);
  });
  it("the several-schedules edit guard leaves plain manual jobs alone", () => {
    expect(severalSchedulesRefusal({ schedules: [{ cron: NINE, timeZone: "UTC" }] }, { timeZone: "Europe/Paris" })).toBeNull();
    expect(severalSchedulesRefusal({ schedules: scheduleList("0 9\n* * *", null) }, { probe: { url: "https://x.test/" } })).toBeNull();
    expect(severalSchedulesRefusal({ schedules: scheduleList(BOTH, "UTC") }, { timeZone: "Europe/Paris" })).toMatch(/several schedules/);
    expect(severalSchedulesRefusal({ schedules: scheduleList(BOTH, "UTC") }, { schedule: NINE })).toBeNull();
  });
});

describe("review round: list edge cases", () => {
  it("a zone suffix is read: Chicago 09:00 and hourly", () => {
    expect(tightestSchedule("0 9 * * * @America/Chicago\n0 * * * *", "UTC", at("08:00")).periodMinutes).toBe(60);
    expect(nextOfSchedules("0 9 * * * @America/Chicago\n0 3 * * *", at("08:00"), "UTC")).toBe(at("15:00"));
  });
  it("a schedule that never fires cannot set the period or abort the loop", () => {
    expect(tightestSchedule("0 0 31 2 *\n0 9 * * *", "UTC", at("08:00")).schedule).toBe("0 9 * * *");
    expect(() => tightestSchedule("0 0 31 2 *", "UTC", at("08:00"))).not.toThrow();
  });
});

describe("fix round 2: a list keeps its readable lines", () => {
  it("a cron typed across two lines is one cron; a real list is never collapsed", () => {
    expect(parseSchedules("0 9\n* * *", "UTC")).toEqual([{ schedule: "0 9 * * *", timeZone: "UTC" }]);
    expect(parseSchedules(BOTH, "UTC")).toHaveLength(2);
  });
  it("one unreadable line does not take the readable one down with it", () => {
    const stored = `${NINE}\n@daily`;
    expect(parseSchedules(stored, "UTC")).toHaveLength(2);
    expect(nextOfSchedules(stored, at("08:00"), "UTC")).toBe(at("09:00"));
    expect(expectedOfSchedules(stored, at("08:00"), at("10:00"), 10, "UTC")).toEqual([at("09:00")]);
    expect(tightestSchedule(stored, "UTC", at("08:00")).schedule).toBe(NINE);
  });
  it("a list where no line is readable is unreadable, as a single bad cron is on master", () => {
    expect(nextOfSchedules("MON-FRI\n@daily", at("08:00"), "UTC")).toBeNull();
    expect(nextOfSchedules("not a cron", at("08:00"), "UTC")).toBeNull();
  });
});

describe("fix round 3: the upgraded grace leaves room for the missed run to alert", () => {
  it("a missed hourly run alerts before the next hourly run, with the upgraded grace of 59", async () => {
    const hourlyAndDaily = "0 * * * *\n0 9 * * *";
    rows = [unionJob({ schedule: hourlyAndDaily, periodMinutes: 60, graceMinutes: 59, lastPingAt: new Date(at("10:00")), nextDueAt: new Date(at("11:00")) }) as unknown as (typeof rows)[number]];
    expect(await sweepAt(at("11:30"))).toEqual({ late: 1, down: 0 });
    expect(await sweepAt(at("11:59") + 30_000)).toEqual({ late: 0, down: 1 });
  });
});

