import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { ApiError } from "@/lib/api-error";
import { createJobFromBody } from "@/lib/checkin-create";
import { recordPingById } from "@/lib/checkins";
import { MAX_PROBES_PER_ACCOUNT, MAX_PROBES_PER_ACCOUNT_PER_RUN, MAX_PROBES_PER_RUN, probeRoomLeft, runDueProbes } from "./probes";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/checkins", async (original) => ({
  ...await original<typeof import("@/lib/checkins")>(),
  recordPingById: vi.fn().mockResolvedValue({ ok: false, reason: "unknown" }),
  createJob: vi.fn().mockResolvedValue({ id: "new-job" }),
}));
vi.mock("@/lib/net-safety", async (original) => ({
  ...await original(),
  resolvePublic: vi.fn().mockResolvedValue([{ address: "203.0.113.7", family: 4 }]),
  pinnedGet: vi.fn().mockResolvedValue({ status: 200, body: "{\"ok\":true}", capped: false }),
}));

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse("2026-12-03T19:00:00Z");
const base = {
  token: "tok", source: "manual", status: "new", timeZone: "UTC", schedule: "30 18 * * *",
  probe: { url: "https://example.com/health.json", expect: [{ path: "ok", op: "eq", value: true }] },
  createdAt: new Date(NOW - 5 * DAY), scheduleChangedAt: null as Date | null,
};
/** Due since 18:30Z today. A larger `age` has waited longer. */
const due = (id: string, userId: string, age: number, lastPingAt: Date | null = new Date(NOW - 2 * DAY - age * MIN)) => ({ ...base, id, userId, name: id, lastPingAt, periodMinutes: 1440, createdAt: new Date(NOW - 5 * DAY - age * MIN) });
const ranIds = () => vi.mocked(recordPingById).mock.calls.map((c) => c[0] as string);

let rows: Record<string, unknown>[] = [];
let probeCount = 0;
const db = { select: () => ({ from: () => ({ where: async () => rows }) }) };
const countDb = { select: () => ({ from: () => ({ where: async () => [{ n: probeCount }] }) }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
  rows = [];
});

describe("the per-account cap is 100", () => {
  const actor = { userId: "user-1", via: "api_key", scopes: ["read", "write"], apiKeyId: "k1", label: "api_key:k1" } as never;
  const body = { name: "Feed check", schedule: "0 * * * *", probe: { url: "https://example.com/health.json", expect: [{ path: "ok", op: "eq", value: true }] } };
  it("is 100, with a per-run turn of 10 per account", () => {
    expect([MAX_PROBES_PER_ACCOUNT, MAX_PROBES_PER_ACCOUNT_PER_RUN, MAX_PROBES_PER_RUN]).toEqual([100, 10, 40]);
  });
  it("an account with 99 probe jobs may create a 100th", async () => {
    probeCount = 99;
    vi.mocked(getDb).mockReturnValue(countDb as never);
    expect(await probeRoomLeft("user-1")).toBe(true);
    await expect(createJobFromBody(actor, body)).resolves.toBeTruthy();
  });
  it("the 101st gets 400 with the cap in the text", async () => {
    probeCount = 100;
    vi.mocked(getDb).mockReturnValue(countDb as never);
    expect(await probeRoomLeft("user-1")).toBe(false);
    const err = await createJobFromBody(actor, body).catch((e) => e as ApiError) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
    expect(err.message).toContain("at most 100 watched URLs per account");
  });
});

describe("runDueProbes gives each account a fair turn", () => {
  it("30 due for A and 5 for B: all 35 run, because free slots fill after round 1", async () => {
    rows = [...Array.from({ length: 30 }, (_, i) => due(`a${i}`, "A", i)), ...Array.from({ length: 5 }, (_, i) => due(`b${i}`, "B", i))];
    const r = await runDueProbes(NOW);
    expect(r).toMatchObject({ ran: 35, deferred: 0 });
    const ids = ranIds();
    expect(ids.filter((id) => id.startsWith("a"))).toHaveLength(30);
    expect(ids.filter((id) => id.startsWith("b"))).toHaveLength(5);
  });
  it("50 due across 6 accounts: runs 40, the longest-waiting within each account's 10", async () => {
    // A holds 20, B to F hold 6 each. A is capped at 10, so 10 + 30 = 40 run.
    rows = [
      ...Array.from({ length: 20 }, (_, i) => due(`A${i}`, "A", i)),
      ...["B", "C", "D", "E", "F"].flatMap((u) => Array.from({ length: 6 }, (_, i) => due(`${u}${i}`, u, i))),
    ];
    expect((await runDueProbes(NOW)).ran).toBe(40);
    const ids = new Set(ranIds());
    // age grows with i, so the longest waiting have the highest i: A10 to A19.
    expect([...ids].filter((id) => id.startsWith("A")).sort()).toEqual(Array.from({ length: 10 }, (_, i) => `A${i + 10}`).sort());
    for (const u of ["B", "C", "D", "E", "F"]) expect([...ids].filter((id) => id.startsWith(u))).toHaveLength(6);
  });
  it("when the total cuts an account's jobs, the longest-waiting go first", async () => {
    // 5 accounts with 10 each = 50 due. 40 run: the 40 oldest overall.
    rows = ["A", "B", "C", "D", "E"].flatMap((u, k) => Array.from({ length: 10 }, (_, i) => due(`${u}${i}`, u, k * 100 + i)));
    expect((await runDueProbes(NOW)).ran).toBe(40);
    const ids = new Set(ranIds());
    for (let i = 0; i < 10; i++) { expect(ids.has(`E${i}`)).toBe(true); expect(ids.has(`A${i}`)).toBe(false); }
  });
  it("a job due earlier goes before one due later when the pass is full", async () => {
    // 41 accounts with one due job each. The early job (due 17:30Z) is last in row order.
    rows = [
      ...Array.from({ length: 40 }, (_, i) => due(`j${i}`, `u${i}`, 0)),
      { ...due("early", "u-early", 0), schedule: "30 17 * * *" },
    ];
    const r = await runDueProbes(NOW);
    expect(r).toMatchObject({ ran: 40, deferred: 1 });
    expect(ranIds()).toContain("early");
  });
});
