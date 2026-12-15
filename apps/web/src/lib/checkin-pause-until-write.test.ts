/** #66 Part 1: pausedUntil is written through PATCH /api/v1/checkins/:id and MCP update_job, with one validator. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));
const requireActor = vi.fn();
vi.mock("@/lib/require-actor", () => ({ requireActor: (...args: unknown[]) => requireActor(...args) }));

const { PATCH } = await import("@/app/api/v1/checkins/[id]/route");
const { handleMessage } = await import("@/lib/mcp/protocol");
const { toolsFor } = await import("@/lib/mcp/tools");
const { cleanPausedUntil } = await import("@/lib/checkins");

const ID = "11111111-2222-4333-8444-555555555555";
const actor = { userId: "user-1", via: "api_key", scopes: ["read", "write"], apiKeyId: "k1", label: "api_key:k1" };
const base = {
  id: ID, userId: "user-1", name: "Weekly usage", factory: null, metricName: null, token: "tok_1", periodMinutes: 60, graceMinutes: 10, project: null, owner: null, alertMode: null, maxRunMinutes: null, minCount: null,
  valueMode: "total", valueCap: null, valueReset: null, dailyThreshold: null, milestone: null, source: "manual", externalRef: null, path: null, schedule: null, timeZone: null, probe: null, requestMethod: null,
  vercelConnectionId: null, vercelProjectId: null, vercelScopeId: null, vercelDeploymentId: null, lastEvidenceCheckedAt: null, evidenceState: null, status: "up", lastPingAt: new Date("2026-12-01T00:00:00Z"),
  lastPingKind: "ok", lastNote: null, nextDueAt: new Date("2026-12-01T01:00:00Z"), missCount: 0, createdAt: new Date("2026-11-01T00:00:00Z"), updatedAt: new Date("2026-11-01T00:00:00Z"), pausedUntil: null as Date | null,
};
let row: typeof base;
let sets: Record<string, unknown>[];

const db = {
  select: () => ({ from: () => ({ where: () => ({ limit: async () => [row], groupBy: async () => [] }) }) }),
  update: (table: unknown) => ({ set: (v: Record<string, unknown>) => ({ where: () => ({ returning: async () => { if (table === schema.checkinJobs) { sets.push(v); row = { ...row, ...v }; } return [row]; } }) }) }),
};

beforeEach(() => {
  vi.clearAllMocks();
  row = { ...base };
  sets = [];
  vi.mocked(getDb).mockReturnValue(db as never);
  requireActor.mockResolvedValue(actor);
});

const patch = (body: unknown) => PATCH(new Request(`https://x.test/api/v1/checkins/${ID}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: ID }) });
const mcp = async (args: Record<string, unknown>) => JSON.stringify(await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "update_job", arguments: { job_id: ID, ...args } } }, toolsFor(actor as never)));
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

describe("pausedUntil through the API and MCP", () => {
  it("stores a valid future time with a zone and returns it, without changing status", async () => {
    const until = inHours(24);
    const res = await patch({ pausedUntil: until });
    expect(res.status).toBe(200);
    const body = await res.json() as { job: { pausedUntil: string | null; status: string } };
    expect(body.job.pausedUntil).toBe(until);
    expect(sets[0].pausedUntil).toEqual(new Date(until));
    expect(sets[0]).not.toHaveProperty("status");
    expect(body.job.status).toBe("paused");
    row = { ...base };
    const viaMcp = await mcp({ pausedUntil: until.replace("Z", "+00:00") });
    expect(viaMcp).toContain(until);
  });

  it.each([
    ["past", () => inHours(-1)],
    ["over 90 days", () => inHours(24 * 91)],
    ["no zone", () => inHours(24).replace("Z", "")],
    ["non-string", () => 1234567890],
    ["not a time", () => "next tuesday"],
  ])("rejects %s with a 400 from the API and an error from MCP, and writes nothing", async (_label, value) => {
    const res = await patch({ pausedUntil: value() });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain("pausedUntil");
    const viaMcp = await mcp({ pausedUntil: value() });
    expect(viaMcp).toContain("pausedUntil");
    expect(viaMcp).toContain("isError");
    expect(sets).toEqual([]);
  });

  it("refuses a time that does not exist instead of rolling it over", () => {
    const now = Date.parse("2027-02-01T00:00:00Z");
    expect(cleanPausedUntil("2027-02-31T09:00:00Z", now).ok).toBe(false);
    expect(cleanPausedUntil("2027-02-10T24:00:00Z", now).ok).toBe(false);
    expect(cleanPausedUntil("2027-02-28T09:00:00+02:00", now)).toEqual({ ok: true, value: new Date("2027-02-28T07:00:00Z") });
  });

  it("null clears it, and paused:false clears it", async () => {
    row = { ...base, pausedUntil: new Date(Date.now() + 3_600_000) };
    const res = await patch({ pausedUntil: null });
    expect(res.status).toBe(200);
    expect(sets[0]).toHaveProperty("pausedUntil", null);
    expect(((await res.json()) as { job: { pausedUntil: unknown } }).job.pausedUntil).toBeNull();
    row = { ...base, pausedUntil: new Date(Date.now() + 3_600_000) };
    expect(await mcp({ paused: false })).toContain("\\\"pausedUntil\\\":null");
    expect(sets[1]).toHaveProperty("pausedUntil", null);
  });
});
