/** #66 Part 3: the job pauses itself through its own link: <link>/pause?until=<ISO>. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import { appendAudit } from "@/lib/audit";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));
const recordPing = vi.fn();
vi.mock("@/lib/checkins", async (orig) => ({ ...(await orig<typeof import("@/lib/checkins")>()), recordPing: (...a: unknown[]) => recordPing(...a) }));

const { GET, POST } = await import("./route");
const { GET: STATUS } = await import("../status/route");

const TOKEN = "tok_secret_123";
const stored = { id: "job-1", userId: "user-1", name: "Weekly usage", token: TOKEN, owner: null, periodMinutes: 60, graceMinutes: 10, status: "up", lastPingAt: new Date("2026-12-01T00:00:00Z"), lastPingKind: "ok", lastNote: null, nextDueAt: new Date("2026-12-01T01:00:00Z"), createdAt: new Date("2026-11-01T00:00:00Z"), source: "manual", schedule: null, timeZone: null, evidenceState: null, probe: null, missCount: 0, pausedUntil: null as Date | null };
let row: typeof stored | null;
let sets: Record<string, unknown>[];
let inserts: unknown[];

const db = {
  select: () => ({ from: () => ({ where: () => ({ limit: async () => (row ? [row] : []), groupBy: async () => [] }) }) }),
  insert: (table: unknown) => ({ values: (v: unknown) => { inserts.push({ table, v }); return { returning: async () => [] }; } }),
  update: (table: unknown) => ({ set: (v: Record<string, unknown>) => ({ where: () => ({ returning: async () => {
    if (table !== schema.checkinJobs || !row) return [];
    sets.push(v);
    row = { ...row, ...v };
    return [row];
  } }) }) }),
};

beforeEach(() => {
  vi.clearAllMocks();
  row = { ...stored };
  sets = [];
  inserts = [];
  vi.mocked(getDb).mockReturnValue(db as never);
});

const pause = (query: string, method: "GET" | "POST" = "GET", token = TOKEN) => (method === "GET" ? GET : POST)(new Request(`https://x.test/api/ping/${token}/pause${query}`, { method }), { params: Promise.resolve({ token, suffix: "pause" }) });
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

describe("<link>/pause?until=", () => {
  it.each(["GET", "POST"] as const)("%s with a valid until sets paused_until, answers 200 with the stored time, writes one audit line and no ping", async (method) => {
    const until = inHours(48);
    const res = await pause(`?until=${encodeURIComponent(until)}`, method);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, pausedUntil: until });
    expect(sets).toHaveLength(1);
    expect(sets[0].pausedUntil).toEqual(new Date(until));
    expect(sets[0]).not.toHaveProperty("status");
    expect(sets[0]).not.toHaveProperty("nextDueAt");
    expect(inserts).toEqual([]);
    expect(recordPing).not.toHaveBeenCalled();
    expect(vi.mocked(appendAudit).mock.calls).toHaveLength(1);
    expect(vi.mocked(appendAudit).mock.calls[0][0]).toMatchObject({ actor: "ping", userId: "user-1", action: "checkin.paused_until", target: "checkin:job-1" });
  });

  it.each([
    ["missing", ""],
    ["empty", "?until="],
    ["past", `?until=${encodeURIComponent(inHours(-1))}`],
    ["over 90 days", `?until=${encodeURIComponent(inHours(24 * 91))}`],
    ["no zone", `?until=${encodeURIComponent(inHours(2).replace("Z", ""))}`],
    ["garbage", "?until=soon"],
  ])("%s until is a 400 and changes nothing", async (_label, query) => {
    const res = await pause(query);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain("until");
    expect(sets).toEqual([]);
    expect(inserts).toEqual([]);
    expect(recordPing).not.toHaveBeenCalled();
    expect(appendAudit).not.toHaveBeenCalled();
  });

  it("an unknown token is a 404 and writes nothing", async () => {
    row = null;
    const res = await pause(`?until=${encodeURIComponent(inHours(2))}`, "GET", "tok_unknown");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, reason: "unknown" });
    expect(inserts).toEqual([]);
    expect(appendAudit).not.toHaveBeenCalled();
  });

  it("/status includes pausedUntil", async () => {
    const until = inHours(5);
    row = { ...stored, pausedUntil: new Date(until) };
    const res = await STATUS(new Request(`https://x.test/api/ping/${TOKEN}/status`), { params: Promise.resolve({ token: TOKEN }) });
    expect(await res.json()).toMatchObject({ ok: true, pausedUntil: until, status: "paused" });
  });
});
