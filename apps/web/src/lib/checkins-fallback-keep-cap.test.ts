/** B21d: an update that sends fallback without maxPerDay keeps the saved cap. Real updateJob and updateJobFromBody over a fake row. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { locateRepo } from "./github-refresh";
import { createJobFromBody } from "./checkin-create";
import { updateJobFromBody } from "./checkin-update";
import { effectiveJobCap } from "./fallback";
import type { Actor } from "./actor";
import { toolsFor } from "./mcp/tools";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./audit", () => ({ appendAudit: vi.fn() }));
vi.mock("./github-refresh", () => ({ locateRepo: vi.fn() }));
vi.mock("./connections", () => ({ getInstallationToken: vi.fn().mockResolvedValue("ghs_x") }));
vi.mock("./auth", () => ({ getAuth: () => ({ api: { getAccessToken: async () => ({ accessToken: "gho_x" }) } }) }));

const T0 = Date.parse("2026-12-10T10:00:00Z");
const ID = "6b1a1f0e-0000-4000-8000-000000000001";
const actor = { userId: "user-1", label: "api_key:k1", via: "api_key", scopes: ["read", "write"], apiKeyId: "k1" } as Actor;
const body = { repo: "acme/jobs", workflow: "a.yml", ref: "main" };
type Fb = Record<string, unknown> | null;
let row: Record<string, unknown>;
let inserted: Record<string, unknown> | null;
const makeRow = (fallback: Fb) => ({
  id: ID, userId: "user-1", name: "Job", factory: null, metricName: null, token: "tok", periodMinutes: 60, graceMinutes: 10, project: null, owner: null, alertMode: null, maxRunMinutes: null, minCount: null,
  valueMode: "total", valueCap: null, valueReset: null, dailyThreshold: null, milestone: null, source: "manual", externalRef: null, path: null, schedule: null, timeZone: null, probe: null, requestMethod: null,
  vercelConnectionId: null, vercelProjectId: null, vercelScopeId: null, vercelDeploymentId: null, lastEvidenceCheckedAt: null, evidenceState: null, status: "up", lastPingAt: new Date(T0), lastPingKind: "ok", lastNote: null,
  nextDueAt: new Date(T0 + 3_600_000), missCount: 0, createdAt: new Date(T0), updatedAt: new Date(T0), pausedUntil: null, fallback,
});
const db = {
  select: () => ({ from: () => ({ where: () => Object.assign(Promise.resolve([row]), { limit: async () => [row], groupBy: async () => [] }) }) }),
  update: () => ({ set: (v: Record<string, unknown>) => ({ where: () => ({ returning: async () => { row = { ...row, ...v }; return [row]; } }) }) }),
  insert: () => ({ values: (v: Record<string, unknown>) => { inserted = v; row = { ...makeRow(null), ...v }; return { returning: async () => [row], onConflictDoNothing: () => ({ returning: async () => [row] }) }; } }),
};
const saved = () => row.fallback as Record<string, unknown> | null;

beforeEach(() => {
  vi.clearAllMocks();
  inserted = null;
  row = makeRow({ ...body, maxPerDay: 1, configuredBy: "api_key:old" });
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(locateRepo).mockResolvedValue({ repo: { id: "n", name: "acme/jobs" }, accountNodeId: "a", connectionId: "c1" } as never);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ permissions: { push: true } }), { status: 200 })));
});

describe("B21d: an omitted maxPerDay keeps the saved one", () => {
  it("1: PATCH without maxPerDay, even with a new workflow, ref and inputs, still reads 1 and still caps at 1", async () => {
    const job = await updateJobFromBody(actor, ID, { fallback: { ...body, workflow: "b.yml", ref: "dev", inputs: { x: "1" } } });
    expect(job?.fallback).toMatchObject({ workflow: "b.yml", ref: "dev", inputs: { x: "1" }, maxPerDay: 1 });
    expect(effectiveJobCap(saved()?.maxPerDay)).toBe(1);
  });
  it("2: the same through MCP update_job", async () => {
    const out = await toolsFor(actor).update_job.run({ job_id: ID, fallback: { ...body, workflow: "c.yml" } }) as { job: { fallback: Record<string, unknown> } };
    expect(out.job.fallback).toMatchObject({ workflow: "c.yml", maxPerDay: 1 });
    expect(effectiveJobCap(saved()?.maxPerDay)).toBe(1);
  });
  it("3: an explicit maxPerDay 3 resets it, and 2 sets 2", async () => {
    await updateJobFromBody(actor, ID, { fallback: { ...body, maxPerDay: 3 } });
    expect(saved()?.maxPerDay).toBe(3);
    await updateJobFromBody(actor, ID, { fallback: { ...body, maxPerDay: 2 } });
    expect(saved()?.maxPerDay).toBe(2);
  });
  it("4: create without maxPerDay stores none, so the cap is 3", async () => {
    await createJobFromBody(actor, { name: "Nightly", periodMinutes: 60, fallback: body });
    expect(inserted?.fallback).toMatchObject(body);
    expect(inserted?.fallback).not.toHaveProperty("maxPerDay");
    expect(effectiveJobCap((inserted?.fallback as { maxPerDay?: number }).maxPerDay)).toBe(3);
  });
  it("a job with no saved cap stays at the default after an update", async () => {
    row = makeRow({ ...body, configuredBy: "api_key:old" });
    await updateJobFromBody(actor, ID, { fallback: { ...body, ref: "dev" } });
    expect(saved()).not.toHaveProperty("maxPerDay");
  });
  it("5: fallback null clears everything, the cap too", async () => {
    const job = await updateJobFromBody(actor, ID, { fallback: null });
    expect(saved()).toBeNull();
    expect(job?.fallback).toBeNull();
  });
});
