import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { updateJob } from "./checkins";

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



describe("updateJob stamps schedule_changed_at only on a real schedule change", () => {
  it("a new schedule sets it to now in the same update", async () => {
    await updateJob("user-1", "job-1", { schedule: "30 18 * * *" }, "test");
    expect(updates).toHaveLength(1);
    expect((updates[0].scheduleChangedAt as Date).getTime()).toBe(NOW);
  });
  it("a new time zone sets it to now in the same update", async () => {
    await updateJob("user-1", "job-1", { timeZone: "UTC" }, "test");
    expect(updates).toHaveLength(1);
    expect((updates[0].scheduleChangedAt as Date).getTime()).toBe(NOW);
  });
  it("repeating the same schedule and time zone does not set it", async () => {
    await updateJob("user-1", "job-1", { schedule: " 0 4 * * * ", timeZone: LA }, "test");
    expect(updates).toHaveLength(1);
    expect(updates[0]).not.toHaveProperty("scheduleChangedAt");
  });
});
