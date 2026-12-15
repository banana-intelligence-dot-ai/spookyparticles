/** #66 follow-up Part 1: paused:false with a pausedUntil date is a 400 from the API and MCP, with the same words. */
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

const MESSAGE = "paused false clears a timed pause; send pausedUntil null or leave it out";

describe("paused:false with a pausedUntil date", () => {
  it("is a 400 from the API and an error from MCP with the same words, and writes nothing", async () => {
    row = { ...base, pausedUntil: new Date(Date.now() + 3_600_000) };
    const res = await patch({ paused: false, pausedUntil: inHours(24) });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain(MESSAGE);
    const viaMcp = await mcp({ paused: false, pausedUntil: inHours(24) });
    expect(viaMcp).toContain(MESSAGE);
    expect(viaMcp).toContain("isError");
    expect(sets).toEqual([]);
  });

  it("paused:false alone, and with pausedUntil null, still clear it", async () => {
    row = { ...base, pausedUntil: new Date(Date.now() + 3_600_000) };
    expect(await mcp({ paused: false })).toContain("\\\"pausedUntil\\\":null");
    expect(sets[0]).toHaveProperty("pausedUntil", null);
    row = { ...base, pausedUntil: new Date(Date.now() + 3_600_000) };
    const res = await patch({ paused: false, pausedUntil: null });
    expect(res.status).toBe(200);
    expect(sets[1]).toHaveProperty("pausedUntil", null);
  });
});
