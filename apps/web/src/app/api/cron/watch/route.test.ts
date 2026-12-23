/** The watch cron runs the daily fallback-workflow pass, and a failure there never marks the watcher unhealthy. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sweepFallbackWorkflows } from "@/lib/fallback-check";

const rows = vi.hoisted(() => [] as unknown[]);
const order = vi.hoisted(() => [] as string[]);
const unclaimedMocks = vi.hoisted(() => ({
  purgeExpiredUnclaimed: vi.fn(async () => 0),
  liveUnclaimedCount: vi.fn(async () => 0),
  unclaimedAlarm: vi.fn(() => ({ ok: true, note: "0 of 5000 live unclaimed check-in links" })),
  pingOwnCheckin: vi.fn(async () => undefined),
}));
const chain = vi.hoisted(() => {
  const c: Record<string, unknown> = {};
  const self = () => c;
  for (const k of ["from", "where", "limit", "onConflictDoUpdate"]) c[k] = self;
  c.values = (v: { name?: string }) => { order.push(`insert:${v?.name ?? ""}`); return c; };
  c.then = (resolve: (v: unknown) => unknown) => resolve(rows);
  return c;
});
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: () => ({ select: () => chain, insert: () => chain }) }));
vi.mock("@/lib/fallback-check", () => ({ sweepFallbackWorkflows: vi.fn() }));
vi.doMock("@/lib/purge", () => ({ purgeRevokedConnectionData: vi.fn(async () => ({})), executeDueDeletions: vi.fn(async () => ({ accounts: 0, rows: 0 })), purgeExpiredOAuth: vi.fn(async () => 0), purgeExpiredUnclaimed: unclaimedMocks.purgeExpiredUnclaimed }));
vi.doMock("@/lib/unclaimed-checkins", () => ({ liveUnclaimedCount: unclaimedMocks.liveUnclaimedCount, unclaimedAlarm: unclaimedMocks.unclaimedAlarm }));
vi.doMock("@/lib/own-checkins", () => ({ UNCLAIMED_CHECKIN_NAME: "Unclaimed check-in links under 80% of the cap", pingOwnCheckin: unclaimedMocks.pingOwnCheckin }));
for (const mod of ["fallback", "probes", "sync", "push-no-deploy-store", "alerts/push-not-deployed", "vercel-monitor", "sitemap-check", "vercel-watch", "checks/sweep", "alerts/digest", "pager", "self-outage", "agent-first", "x-posts/run", "onboarding-watch", "north-star", "checkins"]) {
  vi.doMock(`@/lib/${mod}`, () => new Proxy({}, { get: (_t, name) => (name === "then" ? undefined : name === "pagerEnabled" ? () => false : name === "forgiveOutages" ? async () => [] : name === "runDueProbes" ? async () => ({ deferred: 0, deferredJobIds: [] }) : name === "rereadMailDaily" || name === "sendDigests" ? async () => null : vi.fn(async () => ({}))) }));
}

const { GET } = await import("./route");
const get = () => GET(new Request("http://localhost/api/cron/watch", { headers: { authorization: "Bearer s3cret" } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T12:02:00.000Z"));
  order.length = 0;
  process.env.CRON_SECRET = "s3cret";
});

afterEach(() => vi.useRealTimers());

describe("GET /api/cron/watch fallback workflows", () => {
  it("runs the daily fallback-workflow pass", async () => {
    vi.mocked(sweepFallbackWorkflows).mockResolvedValue({ checked: 0, raised: 0, left: 0 });
    await get();
    expect(sweepFallbackWorkflows).toHaveBeenCalledTimes(1);
  });
  it("a failure in the pass is noted but does not fail the watcher", async () => {
    vi.mocked(sweepFallbackWorkflows).mockResolvedValue({ checked: 0, raised: 0, left: 0 });
    const baseline = (await get()).status;
    vi.mocked(sweepFallbackWorkflows).mockRejectedValue(new Error("github down"));
    expect((await get()).status).toBe(baseline);
  });
});

describe("GET /api/cron/watch ordering", () => {
  it("writes the heartbeat before the fallback pass starts, even when that pass fails", async () => {
    vi.mocked(sweepFallbackWorkflows).mockImplementation(async () => { order.push("sweep"); throw new Error("slow github"); });
    await get();
    expect(order.indexOf("insert:watch")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("insert:watch")).toBeLessThan(order.indexOf("sweep"));
  });
});

it("the watch route calls purgeExpiredUnclaimed in the hourly block", async () => {
  unclaimedMocks.purgeExpiredUnclaimed.mockResolvedValue(3);
  const response = await get();
  expect(unclaimedMocks.purgeExpiredUnclaimed).toHaveBeenCalledTimes(1);
  expect(unclaimedMocks.liveUnclaimedCount).toHaveBeenCalledTimes(1);
  expect(unclaimedMocks.pingOwnCheckin).toHaveBeenCalledWith("Unclaimed check-in links under 80% of the cap", true, "0 of 5000 live unclaimed check-in links", expect.any(Number));
  expect(await response.json()).toMatchObject({ unclaimed: 3 });
});
