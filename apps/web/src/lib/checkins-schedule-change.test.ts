import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { createJob, updateJob } from "./checkins";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("./pager", () => ({ pagerEnabled: vi.fn(), pageGithub: vi.fn() }));
vi.mock("./alerts/channels", () => ({ matchesProject: (a: string, b: string) => a === b, deliverToAll: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));
vi.mock("./claims", () => ({ claimsFor: vi.fn().mockResolvedValue([]), claimFor: vi.fn().mockReturnValue(null) }));
vi.mock("./agent-first", () => ({ shouldDeferToAgent: vi.fn().mockResolvedValue(false) }));

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse("2026-12-03T19:00:00Z");
const LA = "America/Los_Angeles";
const base = {
  id: "job-1", userId: "user-1", name: "Nightly probe", token: "tok", project: null, owner: null, maxRunMinutes: null, minCount: null,
  valueMode: "total", valueCap: null, valueReset: null, dailyThreshold: null, milestone: null, factory: null, metricName: null, alertMode: null,
  periodMinutes: 1440, graceMinutes: 30, schedule: "0 4 * * *", timeZone: LA, probe: null, source: "manual", evidenceState: "ok", path: null,
  status: "new", lastPingAt: null, lastPingKind: null, lastNote: null, missCount: 0,
  nextDueAt: new Date(Date.parse("2026-12-03T12:00:00Z")), createdAt: new Date(NOW - DAY), updatedAt: new Date(NOW - DAY),
};
let row: Record<string, unknown>;
let updates: Record<string, unknown>[] = [];
let inserted: Record<string, unknown>[] = [];
const db = {
  select: () => ({ from: () => ({ where: () => Object.assign(Promise.resolve([row]), { limit: async () => [row], groupBy: async () => [] }) }) }),
  insert: () => ({ values: (v: Record<string, unknown>) => { inserted.push(v); return { returning: async () => [{ ...base, ...v, id: "job-new" }] }; } }),
  update: () => ({ set: (v: Record<string, unknown>) => { updates.push(v); return { where: () => Object.assign(Promise.resolve(), { returning: async () => [{ ...row, ...v }] }) }; } }),
};

beforeEach(() => {
  row = { ...base };
  updates = [];
  inserted = [];
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.mocked(getDb).mockReturnValue(db as never);
});
afterEach(() => vi.useRealTimers());

const due = () => (updates[0].nextDueAt as Date).getTime();
// 05:30 PST on 2026-12-04 is 13:30Z.
const NEXT_0530_LA = Date.parse("2026-12-04T13:30:00Z");

describe("a schedule change never leaves next due in the past", () => {
  it("never-pinged probe created yesterday: new schedule lands on its next occurrence", async () => {
    await updateJob("user-1", "job-1", { schedule: "30 5 * * *" }, "test");
    expect(due()).toBeGreaterThan(NOW);
    expect(due()).toBe(NEXT_0530_LA);
  });
  it("a job last pinged 3 days ago gets a future due time", async () => {
    row = { ...base, status: "up", lastPingAt: new Date(NOW - 3 * DAY), lastPingKind: "ok" };
    await updateJob("user-1", "job-1", { schedule: "30 5 * * *" }, "test");
    expect(due()).toBeGreaterThan(NOW);
    expect(due()).toBe(NEXT_0530_LA);
  });
  it("a time-zone-only change behaves the same", async () => {
    row = { ...base, schedule: "30 5 * * *", timeZone: "UTC" };
    await updateJob("user-1", "job-1", { timeZone: LA }, "test");
    expect(due()).toBeGreaterThan(NOW);
    expect(due()).toBe(NEXT_0530_LA);
  });
  it("unchanged from master: an unchanged schedule plus a period change for a non-scheduled job keeps today's behavior", async () => {
    const last = NOW - 10 * MIN;
    row = { ...base, schedule: null, timeZone: null, status: "up", lastPingAt: new Date(last), lastPingKind: "ok", periodMinutes: 60 };
    await updateJob("user-1", "job-1", { periodMinutes: 30 }, "test");
    expect(due()).toBe(last + 30 * MIN);
  });
  it("a period-only edit on a scheduled job keeps a due, unreported occurrence due", async () => {
    // Pinged at 04:05 PST on Dec 2; today's 04:00 PST (12:00Z) occurrence is due and unreported at 19:00Z.
    row = { ...base, status: "up", lastPingAt: new Date(Date.parse("2026-12-02T12:05:00Z")), lastPingKind: "ok" };
    await updateJob("user-1", "job-1", { periodMinutes: 720 }, "test");
    expect(due()).toBe(Date.parse("2026-12-03T12:00:00Z"));
  });
  it("a max-run-only edit on a scheduled job keeps a due, unreported occurrence due", async () => {
    row = { ...base, status: "up", lastPingAt: new Date(Date.parse("2026-12-02T12:05:00Z")), lastPingKind: "ok" };
    await updateJob("user-1", "job-1", { maxRunMinutes: 30 }, "test");
    expect(due()).toBe(Date.parse("2026-12-03T12:00:00Z"));
  });
  it("the same schedule plus a new period keeps a due, unreported occurrence due", async () => {
    row = { ...base, status: "up", lastPingAt: new Date(Date.parse("2026-12-02T12:05:00Z")), lastPingKind: "ok" };
    await updateJob("user-1", "job-1", { schedule: " 0 4 * * * ", periodMinutes: 720 }, "test");
    expect(due()).toBe(Date.parse("2026-12-03T12:00:00Z"));
  });
  it("the same time zone plus a new period keeps a due, unreported occurrence due", async () => {
    row = { ...base, status: "up", lastPingAt: new Date(Date.parse("2026-12-02T12:05:00Z")), lastPingKind: "ok" };
    await updateJob("user-1", "job-1", { timeZone: LA, periodMinutes: 720 }, "test");
    expect(due()).toBe(Date.parse("2026-12-03T12:00:00Z"));
  });
  it("unchanged from master: createJob starts a scheduled job at the first occurrence after now", async () => {
    await createJob({ userId: "user-1", name: "Nightly probe", factory: null, metricName: null, periodMinutes: 1440, graceMinutes: 30, project: null, owner: null, alertMode: "normal", maxRunMinutes: null, minCount: null, mode: "total", cap: null, resetText: null, dailyThreshold: null, milestone: null, schedule: "30 5 * * *", timeZone: LA, probe: null, actor: "test" });
    expect((inserted[0].nextDueAt as Date).getTime()).toBe(NEXT_0530_LA);
  });
});
