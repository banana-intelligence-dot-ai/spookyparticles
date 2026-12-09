/** #103: the probe pass fills its slots, most overdue first, and never lets a deferred probe look quiet. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { recordPingById } from "@/lib/checkins";
import { pickProbes, runDueProbes } from "./probes";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/checkins", () => ({ recordPingById: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock("@/lib/net-safety", async (original) => ({
  ...await original(),
  resolvePublic: vi.fn().mockResolvedValue([{ address: "203.0.113.7", family: 4 }]),
  pinnedGet: vi.fn().mockResolvedValue({ status: 200, body: "{\"ok\":true}", capped: false }),
}));

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse("2026-12-08T19:00:00Z");
let seq = 0;
const probe = (over: Record<string, unknown> = {}) => ({
  id: `job-${++seq}`, userId: "user-1", name: "Probe", token: "tok", source: "manual", status: "up", timeZone: "UTC",
  schedule: "0 * * * *", periodMinutes: 60, probe: { url: "https://example.com/h.json", expect: [{ path: "ok", op: "eq", value: true }] },
  lastPingAt: new Date(NOW - HOUR), lastPingKind: "ok", createdAt: new Date(NOW - 30 * 24 * HOUR + seq), scheduleChangedAt: null, ...over,
});
let rows: Record<string, unknown>[] = [];
const ranIds = () => vi.mocked(recordPingById).mock.calls.map((c) => c[0]);

beforeEach(() => {
  vi.clearAllMocks();
  seq = 0;
  rows = [];
  vi.mocked(getDb).mockReturnValue({ select: () => ({ from: () => ({ where: async () => rows }) }) } as never);
});

describe("one pass fills every due slot", () => {
  it("31 due probes on one account at :00 all run, including the */5 one", async () => {
    const five = probe({ id: "five", schedule: "*/5 * * * *", periodMinutes: 5, lastPingAt: new Date(NOW - 5 * MIN) });
    const ten = probe({ id: "ten", schedule: "*/10 * * * *", periodMinutes: 10, lastPingAt: new Date(NOW - 10 * MIN) });
    const daily = [1, 2, 3].map(() => probe({ schedule: "0 19 * * *", periodMinutes: 1440, lastPingAt: new Date(NOW - 24 * HOUR) }));
    rows = [...Array.from({ length: 26 }, () => probe()), five, ten, ...daily];
    const r = await runDueProbes(NOW);
    expect(r).toMatchObject({ ran: 31, deferred: 0, deferredJobIds: [] });
    expect(ranIds()).toContain("five");
    expect(ranIds()).toContain("ten");
  });
});

describe("round 1 fairness", () => {
  it("12 probes on A and 3 on B with a pass of 10 and 7 per account: all of B's 3 run", async () => {
    const a = Array.from({ length: 12 }, () => probe({ userId: "A", lastPingAt: new Date(NOW - 2 * HOUR) }));
    const b = Array.from({ length: 3 }, () => probe({ userId: "B" }));
    rows = [...a, ...b];
    const r = await runDueProbes(NOW, { maxPerRun: 10, maxPerAccount: 7 });
    expect(r.ran).toBe(10);
    expect(r.deferred).toBe(5);
    for (const j of b) expect(ranIds()).toContain(j.id);
  });
});

describe("order", () => {
  it("a */5 probe due at 19:00 sorts ahead of an hourly one due at 19:00 with an older last ping", async () => {
    const hourly = probe({ id: "hourly", lastPingAt: new Date(NOW - 3 * HOUR) });
    const five = probe({ id: "five", schedule: "*/5 * * * *", periodMinutes: 5, lastPingAt: new Date(NOW - 5 * MIN) });
    rows = [hourly, five];
    const r = await runDueProbes(NOW, { maxPerRun: 1 });
    expect(ranIds()).toEqual(["five"]);
    expect(r.deferredJobIds).toEqual(["hourly"]);
  });
});

describe("a bigger backlog", () => {
  it("50 due probes: 40 run, 10 are deferred and named", async () => {
    rows = Array.from({ length: 50 }, (_, i) => probe({ userId: `u${i % 5}` }));
    const r = await runDueProbes(NOW);
    expect(r.ran).toBe(40);
    expect(r.deferred).toBe(10);
    expect(r.deferredJobIds).toHaveLength(10);
    expect(new Set(r.deferredJobIds).size).toBe(10);
    for (const id of r.deferredJobIds) expect(ranIds()).not.toContain(id);
  });
});

describe("run order across both rounds", () => {
  const dj = (id: string, userId: string, occurrence: number, periodMinutes: number, created: number) => ({ job: { id, userId, periodMinutes, createdAt: new Date(created) }, occurrence });
  const ids = (r: { due: { id: string }[] }) => r.due.map((j) => j.id);

  it("A's 11th earlier-due probe runs before B's later-due probe", () => {
    const a = Array.from({ length: 11 }, (_, i) => dj(`a${i}`, "A", 1000 + i, 60, i));
    const b = dj("b0", "B", 5000, 60, 0);
    const r = pickProbes([b, ...a], 40, 10);
    expect(r.deferredJobIds).toEqual([]);
    expect(ids(r).indexOf("a10")).toBeGreaterThanOrEqual(0);
    expect(ids(r).indexOf("a10")).toBeLessThan(ids(r).indexOf("b0"));
    expect(ids(r)).toEqual([...a.map((d) => d.job.id), "b0"]);
  });

  it("ties on occurrence and period go to the older createdAt", () => {
    const r = pickProbes([dj("new", "A", 1000, 60, 200), dj("old", "B", 1000, 60, 100)], 40, 10);
    expect(ids(r)).toEqual(["old", "new"]);
  });

  it("a */5 probe due 19:00 sorts before an hourly probe due 19:00", () => {
    const r = pickProbes([dj("hourly", "A", 1000, 60, 0), dj("five", "B", 1000, 5, 999)], 40, 10);
    expect(ids(r)).toEqual(["five", "hourly"]);
  });

  it("runDueProbes checks in that order: the mixed-account case through the real fetch path", async () => {
    const a = Array.from({ length: 11 }, (_, i) => probe({ id: `a${i}`, userId: "A", lastPingAt: new Date(NOW - 3 * HOUR + i * MIN) }));
    const b = probe({ id: "b0", userId: "B", lastPingAt: new Date(NOW - HOUR) });
    rows = [b, ...a];
    await runDueProbes(NOW, { maxPerRun: 40, maxPerAccount: 10 });
    const order = ranIds();
    expect(order).toHaveLength(12);
    expect(order.indexOf("a10")).toBeLessThan(order.indexOf("b0"));
  });
});
