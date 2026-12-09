import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { recordPingById } from "@/lib/checkins";
import { judge, runDueProbes } from "./probes";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/checkins", () => ({ recordPingById: vi.fn().mockResolvedValue({ ok: false, reason: "unknown" }) }));
vi.mock("@/lib/net-safety", async (original) => ({
  ...await original(),
  resolvePublic: vi.fn().mockResolvedValue([{ address: "203.0.113.7", family: 4 }]),
  pinnedGet: vi.fn().mockResolvedValue({ status: 200, body: "{\"ok\":true}", capped: false }),
}));

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse("2026-12-03T19:00:00Z");
const job = {
  id: "job-1", userId: "user-1", name: "Probe", token: "tok", source: "manual", status: "new", timeZone: "UTC",
  schedule: "30 18 * * *", probe: { url: "https://example.com/health.json", expect: [{ path: "ok", op: "eq", value: true }] },
  lastPingAt: null, lastPingKind: null, createdAt: new Date(NOW - 2 * DAY), scheduleChangedAt: null as Date | null,
};
let rows: Record<string, unknown>[] = [];
const db = { select: () => ({ from: () => ({ where: async () => rows }) }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
  rows = [];
});
afterEach(() => vi.useRealTimers());

describe("a timed check never catches up a slot from before its schedule changed", () => {
  it("moved to a slot 30 minutes in the past: runs nothing now, then runs at the next slot", async () => {
    // Moved at 19:00Z to 18:30Z daily: today's 18:30Z slot is from before the change.
    rows = [{ ...job, scheduleChangedAt: new Date(NOW) }];
    expect((await runDueProbes(NOW + 5 * MIN)).ran).toBe(0);
    expect(vi.mocked(recordPingById)).not.toHaveBeenCalled();
    const next = Date.parse("2026-12-04T18:30:00Z");
    expect((await runDueProbes(next + MIN)).ran).toBe(1);
    expect(vi.mocked(recordPingById)).toHaveBeenCalledWith("job-1", "ok", null, next + MIN);
  });
  it("a job whose schedule did not change still catches up a slot missed 30 minutes ago", async () => {
    rows = [{ ...job }];
    expect((await runDueProbes(NOW)).ran).toBe(1);
    expect(vi.mocked(recordPingById)).toHaveBeenCalledTimes(1);
  });
});

describe("the list budget is checked before mapping a whole array", () => {
  it("a path ending at a huge array is refused without reading its elements", () => {
    let reads = 0;
    const huge = new Proxy([] as unknown[], {
      get(target, key, receiver) {
        if (key === "length") return 1_000_000;
        if (typeof key === "string" && /^\d+$/.test(key)) { reads++; return { id: key }; }
        return Reflect.get(target, key, receiver);
      },
      has(target, key) {
        return (typeof key === "string" && /^\d+$/.test(key) && Number(key) < 1_000_000) || Reflect.has(target, key);
      },
    });
    const result = judge({ data: { items: huge } }, [{ path: "data.items", op: "count", cmp: "gte", value: 1 }], "2026-12-03");
    expect(result).toEqual({ ok: false, note: "data.items: too many items (over 10,000)" });
    expect(reads).toBe(0);
  });
});
